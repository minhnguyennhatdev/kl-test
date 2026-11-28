import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { halfOpenRange } from '@databases/postgres/range.js';
import { candidatePairs } from '@modules/scheduling/domain/assignment-strategy.js';
import type { AppointmentRepositoryImplement } from '@modules/scheduling/implements/appointment-repository.implement.js';
import type { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';
import type { BookAppointmentCommand } from '@modules/scheduling/scheduling.interface.js';
import { type TestDatabase, startTestDatabase, truncateBookings } from '@tests/support/postgres.js';
import {
  NOW,
  type SchedulingFixtures,
  at,
  createSchedulingFixtures,
  occupy,
  setStatus,
} from '@tests/support/scheduling-fixtures.js';
import { schedulingServices } from '@tests/support/scheduling-services.js';

/**
 * M4 — what happens to an appointment after it is made. Cancellation and
 * rescheduling both change who holds which slot, so both are settled by the same
 * exclusion constraints as the original booking.
 */
describe('the appointment lifecycle', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let service: BookingServiceImplement;
  let repository: AppointmentRepositoryImplement;

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    ({ booking: service, repository } = schedulingServices(db.dataSource, NOW));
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

  /** Fills both general technicians at 09:00, leaving nothing qualified free. */
  const fillTheMorning = async () => {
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
  };

  const eventsOf = async (appointmentId: string) => {
    const { rows } = await db.pool.query<{ event_type: string }>(
      'SELECT event_type FROM appointment_event WHERE appointment_id = $1 ORDER BY id',
      [appointmentId],
    );
    return rows.map((row) => row.event_type);
  };

  describe('D1 · cancellation', () => {
    it('releases the slot the moment it commits', async () => {
      await fillTheMorning();
      await expect(service.book(command())).rejects.toMatchObject({
        code: 'no-qualified-technician',
      });

      const victim = await db.pool.query<{ id: string }>(
        'SELECT id FROM appointment WHERE technician_id = $1',
        [fx.technicians.dave],
      );
      await service.cancel({
        principalDealershipId: fx.dealershipId,
        appointmentId: victim.rows[0].id,
        reason: 'customer rang to cancel',
      });

      const { appointment } = await service.book(command());

      expect(appointment.technician.id).toBe(fx.technicians.dave);
    });

    it('records the cancellation and publishes it', async () => {
      const { appointment } = await service.book(command());

      const cancelled = await service.cancel({
        principalDealershipId: fx.dealershipId,
        appointmentId: appointment.id,
      });

      const outbox = await db.pool.query<{ topic: string }>('SELECT topic FROM outbox ORDER BY id');

      expect(cancelled.status).toBe('CANCELLED');
      expect(await eventsOf(appointment.id)).toEqual([
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_CANCELLED',
      ]);
      expect(outbox.rows.map((row) => row.topic)).toEqual([
        'appointment.confirmed',
        'appointment.cancelled',
      ]);
    });

    it('answers a retried cancellation instead of refusing it', async () => {
      const { appointment } = await service.book(command());
      const cancel = () =>
        service.cancel({
          principalDealershipId: fx.dealershipId,
          appointmentId: appointment.id,
        });

      const first = await cancel();
      const second = await cancel();

      expect(second).toEqual(first);
      // The second call changed nothing, so it announced nothing.
      expect(await eventsOf(appointment.id)).toEqual([
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_CANCELLED',
      ]);
    });

    it('D5 · refuses to cancel a job that is already finished', async () => {
      const { appointment } = await service.book(command());
      await setStatus(db.pool, appointment.id, 'COMPLETED');

      await expect(
        service.cancel({
          principalDealershipId: fx.dealershipId,
          appointmentId: appointment.id,
        }),
      ).rejects.toMatchObject({ code: 'illegal-status-transition' });
    });

    it('F3 · will not cancel another dealership’s appointment, or admit it exists', async () => {
      const { appointment } = await service.book(command());

      await expect(
        service.cancel({
          principalDealershipId: fx.otherDealershipId,
          appointmentId: appointment.id,
        }),
      ).rejects.toMatchObject({ code: 'appointment-not-found' });
    });

    it('requires a dealership scope at all', async () => {
      const { appointment } = await service.book(command());

      await expect(service.cancel({ appointmentId: appointment.id })).rejects.toMatchObject({
        code: 'dealership-scope-violation',
      });
    });
  });

  describe('D3 · a no-show keeps its slot', () => {
    it('does not free the workshop for someone else', async () => {
      await fillTheMorning();
      const noShow = await db.pool.query<{ id: string }>(
        'SELECT id FROM appointment WHERE technician_id = $1',
        [fx.technicians.dave],
      );
      await setStatus(db.pool, noShow.rows[0].id, 'NO_SHOW');

      // The customer may still turn up late, so the slot stays theirs.
      await expect(service.book(command())).rejects.toMatchObject({
        code: 'no-qualified-technician',
      });
    });
  });

  describe('D2 · rescheduling', () => {
    const move = (appointmentId: string, desiredStart: Date, extra = {}) =>
      service.reschedule({
        principalDealershipId: fx.dealershipId,
        appointmentId,
        desiredStart,
        ...extra,
      });

    it('moves onto a time that overlaps the slot it is vacating', async () => {
      const { appointment } = await service.book(command({ desiredStart: at('09:00') }));

      const result = await move(appointment.id, at('09:30'));

      expect(result.appointment.id).toBe(appointment.id);
      expect(result.appointment.serviceStartsAt).toBe(at('09:30').toISOString());
      expect(result.appointment.serviceEndsAt).toBe(at('10:30').toISOString());
      expect(result.movedFrom.serviceStartsAt).toBe(at('09:00').toISOString());
    });

    it('leaves exactly one appointment behind, not two', async () => {
      const { appointment } = await service.book(command());
      await move(appointment.id, at('14:00'));

      const { rows } = await db.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM appointment WHERE status <> 'CANCELLED'`,
      );

      expect(rows[0].n).toBe(1);
    });

    it('frees the time it left', async () => {
      const { appointment } = await service.book(command({ desiredStart: at('09:00') }));
      await move(appointment.id, at('14:00'));

      const second = await service.book(command({ vin: fx.vins[1], desiredStart: at('09:00') }));

      expect(second.appointment.serviceStartsAt).toBe(at('09:00').toISOString());
    });

    it('records the move and publishes it', async () => {
      const { appointment } = await service.book(command());
      await move(appointment.id, at('14:00'));

      const outbox = await db.pool.query<{
        topic: string;
        payload: { previousServiceStartsAt: string };
      }>("SELECT topic, payload FROM outbox WHERE topic = 'appointment.rescheduled'");

      expect(await eventsOf(appointment.id)).toEqual([
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_RESCHEDULED',
      ]);
      expect(outbox.rows[0].payload.previousServiceStartsAt).toBe(at('09:00').toISOString());
    });

    it('refuses a move onto a slot nothing is free for, and leaves the original alone', async () => {
      const { appointment } = await service.book(command({ desiredStart: at('09:00') }));
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('14:00'),
        to: at('15:00'),
      });
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.priya,
        serviceBayId: fx.bays.two,
        vin: fx.vins[2],
        from: at('14:00'),
        to: at('15:00'),
      });

      await expect(move(appointment.id, at('14:00'))).rejects.toMatchObject({
        code: 'no-qualified-technician',
      });

      const unchanged = await service.findById(fx.dealershipId, appointment.id);
      expect(unchanged.serviceStartsAt).toBe(at('09:00').toISOString());
    });

    it('reassigns rather than clinging to the original technician', async () => {
      const { appointment } = await service.book(
        command({
          desiredStart: at('09:00'),
          preferredTechnicianId: fx.technicians.dave,
        }),
      );
      expect(appointment.technician.id).toBe(fx.technicians.dave);

      // Dave is busy at 14:00, so the move has to find Priya.
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('14:00'),
        to: at('15:00'),
      });

      const result = await move(appointment.id, at('14:00'));

      expect(result.appointment.technician.id).toBe(fx.technicians.priya);
    });

    it('refuses to move a cancelled appointment', async () => {
      const { appointment } = await service.book(command());
      await service.cancel({
        principalDealershipId: fx.dealershipId,
        appointmentId: appointment.id,
      });

      await expect(move(appointment.id, at('14:00'))).rejects.toMatchObject({
        code: 'illegal-status-transition',
      });
    });

    it('applies the same calendar rules as a first booking', async () => {
      const { appointment } = await service.book(command());

      await expect(move(appointment.id, at('07:00'))).rejects.toMatchObject({
        code: 'outside-opening-hours',
      });
    });

    it('F3 · will not move another dealership’s appointment', async () => {
      const { appointment } = await service.book(command());

      await expect(
        service.reschedule({
          principalDealershipId: fx.otherDealershipId,
          appointmentId: appointment.id,
          desiredStart: at('14:00'),
        }),
      ).rejects.toMatchObject({ code: 'appointment-not-found' });
    });
  });

  describe('ASM-3 · a refusal carries the nearest alternatives', () => {
    it('suggests bookable starts either side of the one that failed', async () => {
      await fillTheMorning();

      const failure = await service.book(command({ desiredStart: at('09:00') })).catch((e) => e);

      expect(failure.code).toBe('no-qualified-technician');
      const alternatives = failure.detail.alternatives as Array<{
        startsAt: string;
      }>;
      expect(alternatives).toHaveLength(3);
      // 08:00 is the nearest free start; 09:00 to 10:00 is taken outright.
      expect(alternatives[0].startsAt).toBe(at('08:00').toISOString());
      for (const alternative of alternatives) {
        expect(alternative.startsAt).not.toBe(at('09:00').toISOString());
      }
    });

    it('offers no alternatives when the dealership could never do the job', async () => {
      const failure = await service
        .book(command({ serviceTypeCode: 'BODY_REPAIR' }))
        .catch((e) => e);

      // A permanent refusal has no better time to offer.
      expect(failure.code).toBe('no-skilled-technician');
      expect(failure.detail.alternatives).toBeUndefined();
    });
  });

  /**
   * B5. Assignment is greedy and the candidate list is capped, so a feasible pair
   * past the cap is never tried. This test documents the limitation rather than
   * hiding it: the fix is a matching pass over the whole candidate set, which is
   * a worthwhile change and not one to make silently.
   */
  describe('B5 · the known limitation', () => {
    const inputFor = async (pairs: ReturnType<typeof candidatePairs>) => {
      const { rows } = await db.pool.query<{ id: string }>(
        'SELECT id FROM vehicle WHERE vin = $1',
        [fx.vins[3]],
      );
      return {
        idempotencyKey: randomUUID(),
        requestFingerprint: 'fingerprint',
        pairs,
        dealershipId: fx.dealershipId,
        customerId: fx.customerId,
        vehicleId: rows[0].id,
        serviceTypeId: fx.serviceTypes.interim,
        serviceStartsAt: at('09:00'),
        serviceEndsAt: at('10:00'),
        blockingRange: halfOpenRange(at('09:00'), at('10:00')),
      };
    };

    it('gives up although a pair beyond the cap would have worked', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vin: fx.vins[1],
        from: at('09:00'),
        to: at('10:00'),
      });

      const technicians = [
        { id: fx.technicians.dave, loadCount: 0 },
        { id: fx.technicians.priya, loadCount: 0 },
      ];
      const bays = [
        { id: fx.bays.one, loadCount: 0 },
        { id: fx.bays.two, loadCount: 0 },
      ];

      const capped = await repository.createAppointment(
        await inputFor(candidatePairs(technicians, bays, 1)),
      );
      expect(capped.kind).toBe('exhausted');

      // The same request with the cap lifted finds Priya in Bay 2 immediately,
      // which is what the capped attempt failed to reach.
      const uncapped = await repository.createAppointment(
        await inputFor(candidatePairs(technicians, bays, 8)),
      );
      expect(uncapped.kind).toBe('created');
    });
  });
});
