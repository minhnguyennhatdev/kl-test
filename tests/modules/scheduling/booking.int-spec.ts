import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { halfOpenRange } from '@databases/postgres/range.js';
import type { AppointmentRepositoryImplement } from '@modules/scheduling/implements/appointment-repository.implement.js';
import type { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';
import type { BookAppointmentCommand } from '@modules/scheduling/scheduling.interface.js';
import {
  NOW,
  type SchedulingFixtures,
  at,
  blackoutBay,
  createSchedulingFixtures,
  occupy,
} from '@tests/support/scheduling-fixtures.js';
import { type TestDatabase, startTestDatabase, truncateBookings } from '@tests/support/postgres.js';
import { schedulingServices } from '@tests/support/scheduling-services.js';

/**
 * M3 — the booking write path, against a real PostgreSQL.
 *
 * The service narrows and ranks candidates; the database decides whether the
 * booking is legal. These tests exercise both halves, and in particular the
 * places where the two disagree because someone else booked in between.
 */
describe('booking a service appointment', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let repository: AppointmentRepositoryImplement;
  let service: BookingServiceImplement;

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    ({ repository, booking: service } = schedulingServices(db.db, NOW));
  });

  afterAll(async () => {
    await db.stop();
  });

  afterEach(async () => {
    await truncateBookings(db.pool);
  });

  const command = (overrides: Partial<BookAppointmentCommand> = {}): BookAppointmentCommand => ({
    idempotencyKey: randomUUID(),
    dealershipId: fx.dealershipId,
    vin: fx.vins[0],
    serviceTypeCode: 'INTERIM_SERVICE',
    desiredStart: at('09:00'),
    ...overrides,
  });

  const countAppointments = async () => {
    const { rows } = await db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM appointment WHERE status <> 'CANCELLED'`,
    );
    return rows[0].n;
  };

  describe('A1 · the happy path', () => {
    it('assigns a qualified technician and a capable bay', async () => {
      const { appointment, replayed } = await service.book(command());

      expect(replayed).toBe(false);
      expect(appointment.status).toBe('CONFIRMED');
      expect(appointment.serviceStartsAt).toBe(at('09:00').toISOString());
      expect(appointment.serviceEndsAt).toBe(at('10:00').toISOString());
      expect([fx.technicians.dave, fx.technicians.priya]).toContain(appointment.technician.id);
      expect([fx.bays.one, fx.bays.two, fx.bays.ev]).toContain(appointment.serviceBay.id);
      expect(appointment.vehicle.vin).toBe(fx.vins[0]);
    });

    it('A3 · picks the only pair that can do a specialist job', async () => {
      const { appointment } = await service.book(
        command({ serviceTypeCode: 'EV_BATTERY_HEALTH', vin: fx.vins[1] }),
      );

      expect(appointment.technician.id).toBe(fx.technicians.evan);
      expect(appointment.serviceBay.id).toBe(fx.bays.ev);
      // 120 minutes, from the service type rather than the request.
      expect(appointment.serviceEndsAt).toBe(at('11:00').toISOString());
    });

    it('writes an audit event and an outbox message in the same transaction', async () => {
      const { appointment } = await service.book(command());

      const events = await db.pool.query<{ event_type: string }>(
        'SELECT event_type FROM appointment_event WHERE appointment_id = $1',
        [appointment.id],
      );
      const outbox = await db.pool.query<{
        topic: string;
        payload: { appointmentId: string };
      }>('SELECT topic, payload FROM outbox');

      expect(events.rows.map((row) => row.event_type)).toEqual(['APPOINTMENT_CONFIRMED']);
      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0].topic).toBe('appointment.confirmed');
      expect(outbox.rows[0].payload.appointmentId).toBe(appointment.id);
    });

    it('G1 · a failure mid-booking leaves no row, no event and no claimed key', async () => {
      // Fail the outbox insert, which the repository writes last. Everything
      // before it has already succeeded, so anything that survives was not in
      // the transaction it claimed to be in.
      await db.pool.query(`
        CREATE OR REPLACE FUNCTION g1_outbox_fails() RETURNS trigger AS $BODY$
          BEGIN RAISE EXCEPTION 'simulated failure writing the outbox'; END;
        $BODY$ LANGUAGE plpgsql;
        CREATE TRIGGER g1_outbox_fails BEFORE INSERT ON outbox
          FOR EACH ROW EXECUTE FUNCTION g1_outbox_fails();
      `);

      const key = randomUUID();
      try {
        await expect(service.book(command({ idempotencyKey: key }))).rejects.toThrow();
      } finally {
        await db.pool.query('DROP TRIGGER g1_outbox_fails ON outbox');
      }

      const counts = await db.pool.query<{ table: string; n: number }>(`
        SELECT 'appointment' AS table, count(*)::int AS n FROM appointment
        UNION ALL SELECT 'appointment_event', count(*)::int FROM appointment_event
        UNION ALL SELECT 'outbox', count(*)::int FROM outbox
        UNION ALL SELECT 'idempotency_key', count(*)::int FROM idempotency_key
      `);

      expect(counts.rows).toEqual([
        { table: 'appointment', n: 0 },
        { table: 'appointment_event', n: 0 },
        { table: 'outbox', n: 0 },
        // Releasing the key matters most: a caller whose booking failed must be
        // able to retry it, not be told for ever that it is already in flight.
        { table: 'idempotency_key', n: 0 },
      ]);

      // And the retry works, now that the failure is gone.
      const { appointment } = await service.book(command({ idempotencyKey: key }));
      expect(appointment.status).toBe('CONFIRMED');
    });
  });

  describe('assignment strategy', () => {
    it('levels the workload instead of always picking the same technician', async () => {
      // Dave already has an afternoon job, so the morning should go to Priya.
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[4],
        from: at('13:00'),
        to: at('14:00'),
      });

      const { appointment } = await service.book(command());

      expect(appointment.technician.id).toBe(fx.technicians.priya);
    });

    it('ASM-1 · honours a preferred technician as a hint', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[4],
        from: at('13:00'),
        to: at('14:00'),
      });

      const { appointment } = await service.book(
        command({ preferredTechnicianId: fx.technicians.dave }),
      );

      expect(appointment.technician.id).toBe(fx.technicians.dave);
    });

    it('never lets the hint override qualification', async () => {
      // Evan is EV-only, so he is not a candidate for an interim service.
      const { appointment } = await service.book(
        command({ preferredTechnicianId: fx.technicians.evan }),
      );

      expect(appointment.technician.id).not.toBe(fx.technicians.evan);
    });
  });

  describe('B1, B2, B7 · four different ways to say no', () => {
    it('B2 · every qualified technician busy is a 409-shaped answer', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('09:00'),
        to: at('10:00'),
      });
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.priya,
        serviceBayId: fx.bays.two,
        vin: fx.vins[2],
        from: at('09:00'),
        to: at('10:00'),
      });

      await expect(service.book(command())).rejects.toMatchObject({
        code: 'no-qualified-technician',
      });
    });

    it('B1 · every capable bay occupied is a different answer again', async () => {
      for (const bay of [fx.bays.one, fx.bays.two, fx.bays.ev]) {
        await blackoutBay(db.pool, bay, at('09:00'), at('10:00'));
      }

      await expect(service.book(command())).rejects.toMatchObject({
        code: 'no-bay-available',
      });
    });

    it('B7 · a skill nobody holds is permanent, not "try later"', async () => {
      await expect(service.book(command({ serviceTypeCode: 'BODY_REPAIR' }))).rejects.toMatchObject(
        { code: 'no-skilled-technician' },
      );
    });

    it('B7 · equipment no bay has is permanent too', async () => {
      await expect(service.book(command({ serviceTypeCode: 'PAINT' }))).rejects.toMatchObject({
        code: 'no-capable-bay',
      });
    });
  });

  describe('E1, E2 · things that do not exist here', () => {
    it('E1 · refuses an unknown VIN', async () => {
      await expect(service.book(command({ vin: 'NOSUCHVIN0000001' }))).rejects.toMatchObject({
        code: 'vehicle-not-found',
      });
    });

    it("E1 · refuses another dealership's vehicle, without saying it exists", async () => {
      await expect(service.book(command({ vin: fx.foreignVin }))).rejects.toMatchObject({
        code: 'vehicle-not-found',
      });
    });

    it('E2 · refuses a service this dealership does not offer', async () => {
      await expect(service.book(command({ serviceTypeCode: 'MOT' }))).rejects.toMatchObject({
        code: 'service-not-offered',
      });
    });

    it('F3 · refuses to book across a dealership boundary', async () => {
      await expect(
        service.book(command({ principalDealershipId: fx.otherDealershipId })),
      ).rejects.toMatchObject({ code: 'dealership-scope-violation' });
    });
  });

  describe('calendar rules reach the write path', () => {
    it('C1 · refuses a slot before the dealership opens', async () => {
      await expect(service.book(command({ desiredStart: at('07:00') }))).rejects.toMatchObject({
        code: 'outside-opening-hours',
      });
    });

    it('C2 · refuses a job that would finish after closing', async () => {
      await expect(service.book(command({ desiredStart: at('17:30') }))).rejects.toMatchObject({
        code: 'outside-opening-hours',
      });
    });

    it('C7 · refuses a booking inside the lead time', async () => {
      await expect(
        service.book(command({ desiredStart: new Date(NOW.getTime() + 30 * 60_000) })),
      ).rejects.toMatchObject({ code: 'lead-time-violation' });
    });
  });

  describe('E3 · a vehicle cannot be in two places', () => {
    it('refuses the same car at an overlapping time, on a different technician and bay', async () => {
      await service.book(command({ desiredStart: at('09:00') }));

      await expect(
        service.book(
          command({
            serviceTypeCode: 'EV_BATTERY_HEALTH',
            desiredStart: at('09:30'),
          }),
        ),
      ).rejects.toMatchObject({ code: 'vehicle-already-booked' });

      expect(await countAppointments()).toBe(1);
    });
  });

  describe('E4 · idempotency', () => {
    it('replays the original booking instead of creating a second one', async () => {
      const request = command();

      const first = await service.book(request);
      const second = await service.book(request);

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.appointment.id).toBe(first.appointment.id);
      expect(await countAppointments()).toBe(1);
    });

    /**
     * One EV technician and one EV bay, so the first booking leaves the planner
     * nothing to offer. The retry must be answered from the key rather than
     * planned again, because the planner cannot tell a retry from a rival.
     */
    it('replays although the booking took the last pair', async () => {
      const request = command({ serviceTypeCode: 'EV_BATTERY_HEALTH' });

      const first = await service.book(request);
      const second = await service.book(request);

      expect(second.replayed).toBe(true);
      expect(second.appointment.id).toBe(first.appointment.id);
      expect(await countAppointments()).toBe(1);
    });

    it('refuses a key reused for a different request', async () => {
      const key = randomUUID();
      await service.book(command({ idempotencyKey: key }));

      await expect(
        service.book(command({ idempotencyKey: key, desiredStart: at('11:00') })),
      ).rejects.toMatchObject({ code: 'idempotency-key-reused' });
    });

    // Same key, same now-full slot, a different car: a client bug, and saying
    // "no technician" instead would send them looking in the wrong place.
    it('calls out a reused key rather than the full slot it is asking about', async () => {
      const key = randomUUID();
      const first = { idempotencyKey: key, serviceTypeCode: 'EV_BATTERY_HEALTH' };
      await service.book(command(first));

      await expect(service.book(command({ ...first, vin: fx.vins[1] }))).rejects.toMatchObject({
        code: 'idempotency-key-reused',
      });
    });

    it('releases the key when the booking it guarded failed', async () => {
      const key = randomUUID();
      // BODY_REPAIR fails before the transaction, so the key was never claimed.
      await expect(
        service.book(command({ idempotencyKey: key, serviceTypeCode: 'BODY_REPAIR' })),
      ).rejects.toMatchObject({ code: 'no-skilled-technician' });

      const { rows } = await db.pool.query('SELECT key FROM idempotency_key WHERE key = $1', [key]);
      expect(rows).toHaveLength(0);
    });
  });

  describe('B4 · concurrent bookings for the same slot', () => {
    it('hands out exactly the capacity that exists, and no more', async () => {
      // Two general technicians, so two of five simultaneous requests can win.
      const attempts = await Promise.allSettled(
        fx.vins
          .slice(0, 5)
          .map((vin) => service.book(command({ vin, idempotencyKey: randomUUID() }))),
      );

      const created = attempts.filter((a) => a.status === 'fulfilled');
      const refused = attempts.filter((a) => a.status === 'rejected');

      expect(created).toHaveLength(2);
      expect(refused).toHaveLength(3);
      for (const failure of refused) {
        // Either the read saw the slot gone, or the write lost the race.
        expect(['no-qualified-technician', 'no-bay-available', 'slot-unavailable']).toContain(
          (failure as PromiseRejectedResult).reason.code,
        );
      }
      expect(await countAppointments()).toBe(2);
    });
  });

  /**
   * G2 and G3. In Postgres a constraint violation aborts the whole transaction,
   * so retrying the next candidate pair only works inside a SAVEPOINT. Without
   * one the second attempt dies with 25P02 instead of booking.
   */
  describe('G2, G3 · losing the race between the read and the write', () => {
    const vehicleIdOf = async (vin: string) => {
      const { rows } = await db.pool.query<{ id: string }>(
        'SELECT id FROM vehicle WHERE vin = $1',
        [vin],
      );
      return rows[0].id;
    };

    const createInput = async (pairs: Array<{ technicianId: string; serviceBayId: string }>) => ({
      idempotencyKey: randomUUID(),
      requestFingerprint: 'fingerprint',
      pairs,
      dealershipId: fx.dealershipId,
      customerId: fx.customerId,
      vehicleId: await vehicleIdOf(fx.vins[3]),
      serviceTypeId: fx.serviceTypes.interim,
      serviceStartsAt: at('09:00'),
      serviceEndsAt: at('10:00'),
      blockingRange: halfOpenRange(at('09:00'), at('10:00')),
    });

    it('G3 · gives up cleanly when every candidate pair was taken in between', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('09:00'),
        to: at('10:00'),
      });

      const input = await createInput([
        { technicianId: fx.technicians.dave, serviceBayId: fx.bays.one },
      ]);
      const outcome = await repository.createAppointment(input);

      expect(outcome.kind).toBe('exhausted');
      expect(await countAppointments()).toBe(1);

      // The key must go back with the booking it was guarding. Leaving it
      // claimed would refuse the caller's own legitimate retry for ever.
      const { rows } = await db.pool.query('SELECT key FROM idempotency_key WHERE key = $1', [
        input.idempotencyKey,
      ]);
      expect(rows).toHaveLength(0);
    });

    it('G2 · recovers from a conflict and books the next pair in the same transaction', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('09:00'),
        to: at('10:00'),
      });

      const outcome = await repository.createAppointment(
        await createInput([
          { technicianId: fx.technicians.dave, serviceBayId: fx.bays.one },
          { technicianId: fx.technicians.priya, serviceBayId: fx.bays.two },
        ]),
      );

      expect(outcome.kind).toBe('created');
      if (outcome.kind === 'created') {
        expect(outcome.appointment.technician.id).toBe(fx.technicians.priya);
      }
      expect(await countAppointments()).toBe(2);
    });
  });
});
