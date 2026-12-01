import { randomUUID } from 'node:crypto';
import { DataSource, type Logger } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FixedClock } from '@tests/support/fixed-clock.js';
import { noopMetrics } from '@tests/support/noop-metrics.js';
import { AvailabilityRepository } from '@modules/availability/availability.repository.js';
import { AvailabilityService } from '@modules/availability/availability.service.js';
import type { AppointmentService } from '@modules/appointment/appointment.service.js';
import { type TestDatabase, startTestDatabase, truncateBookings } from '@tests/support/postgres.js';
import {
  NOW,
  type SchedulingFixtures,
  TEST_DAY,
  at,
  blackoutBay,
  createSchedulingFixtures,
  occupy,
} from '@tests/support/scheduling-fixtures.js';
import { schedulingServices } from '@tests/support/scheduling-services.js';

/**
 * M4 — the advisory read path (ADR 0003). What this returns may be stale by the
 * time anyone acts on it; the tests that matter are the ones proving it does not
 * mislead, and that answering costs the same whatever window is asked for.
 */
describe('browsing availability', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let availability: AvailabilityService;
  let booking: AppointmentService;

  const day = (from = '00:00', to?: string) => ({
    from: at(from),
    to: to ? at(to) : new Date(`${TEST_DAY}T23:59:00Z`),
  });

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    ({ availability, appointments: booking } = schedulingServices(db.dataSource, NOW));
  });

  afterAll(async () => {
    await db.stop();
  });

  afterEach(async () => {
    await truncateBookings(db.pool);
  });

  /** The grid lists full slots too; these are the ones a booking could take. */
  const bookable = (view: { slots: Array<{ startsAt: string; capacity: number }> }) =>
    view.slots.filter((slot) => slot.capacity > 0).map((slot) => slot.startsAt);

  const search = (overrides: Record<string, unknown> = {}) =>
    availability.search({
      dealershipId: fx.dealershipId,
      serviceTypeCode: 'INTERIM_SERVICE',
      ...day(),
      ...overrides,
    });

  describe('A2 · browse, then book what was offered', () => {
    it('offers the workshop’s own grid', async () => {
      const result = await search();

      expect(result.timezone).toBe('Europe/London');
      expect(result.serviceType.durationMinutes).toBe(60);
      expect(result.slots[0].startsAt).toBe(at('08:00').toISOString());
      expect(result.slots.at(-1)?.startsAt).toBe(at('17:00').toISOString());
    });

    it('books a slot it just offered', async () => {
      const offered = await search();
      const slot = offered.slots[0];

      const { appointment } = await booking.book({
        idempotencyKey: randomUUID(),
        dealershipId: fx.dealershipId,
        vehicleId: fx.vehicleIds[0],
        serviceTypeCode: 'INTERIM_SERVICE',
        desiredStart: new Date(slot.startsAt),
      });

      expect(appointment.serviceStartsAt).toBe(slot.startsAt);
      expect(appointment.serviceEndsAt).toBe(slot.endsAt);
    });

    it('stops offering a slot once it is fully booked', async () => {
      // Both general technicians, so nothing qualified is left at 09:00.
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vehicleId: fx.vehicleIds[1],
        from: at('09:00'),
        to: at('10:00'),
      });
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.priya,
        serviceBayId: fx.bays.two,
        vehicleId: fx.vehicleIds[2],
        from: at('09:00'),
        to: at('10:00'),
      });

      const view = await search();
      const starts = bookable(view);

      expect(starts).not.toContain(at('09:00').toISOString());
      expect(starts).not.toContain(at('08:30').toISOString());
      expect(starts).toContain(at('10:00').toISOString());

      // Still listed, so the advisor can say "taken" rather than "we are shut".
      expect(view.slots.find((slot) => slot.startsAt === at('09:00').toISOString())).toMatchObject({
        capacity: 0,
      });
    });

    it('counts the capacity still free rather than just saying “some”', async () => {
      await occupy(db.pool, fx, {
        technicianId: fx.technicians.dave,
        serviceBayId: fx.bays.one,
        vehicleId: fx.vehicleIds[1],
        from: at('11:00'),
        to: at('12:00'),
      });

      const eleven = (await search()).slots.find(
        (slot) => slot.startsAt === at('11:00').toISOString(),
      );

      // Priya is left, and two of the three bays.
      expect(eleven).toMatchObject({
        technicians: 1,
        serviceBays: 2,
        capacity: 1,
      });
    });
  });

  describe('F2 · a bay out for maintenance behaves exactly like a booking', () => {
    it('removes the starts the blackout covers, and no others', async () => {
      for (const bay of [fx.bays.one, fx.bays.two, fx.bays.ev]) {
        await blackoutBay(db.pool, bay, at('13:00'), at('14:00'));
      }

      const starts = bookable(await search());

      expect(starts).not.toContain(at('12:30').toISOString());
      expect(starts).not.toContain(at('13:00').toISOString());
      expect(starts).toContain(at('12:00').toISOString());
      expect(starts).toContain(at('14:00').toISOString());
    });
  });

  describe('A3 · a specialist job sees only the pair that can do it', () => {
    it('offers the EV bay’s calendar, not the workshop’s', async () => {
      await blackoutBay(db.pool, fx.bays.ev, at('08:00'), at('12:00'));

      const starts = bookable(await search({ serviceTypeCode: 'EV_BATTERY_HEALTH' }));

      // 120-minute job, one EV bay, blacked out all morning.
      expect(starts[0]).toBe(at('12:00').toISOString());
      expect(starts.at(-1)).toBe(at('16:00').toISOString());
    });

    it('offers nothing at all for a job the dealership cannot do', async () => {
      expect((await search({ serviceTypeCode: 'BODY_REPAIR' })).slots).toEqual([]);
    });
  });

  describe('the cost of answering', () => {
    /** Counts the round trips one search makes, through TypeORM's logger hook. */
    const countingSearch = async (from: Date, to: Date): Promise<number> => {
      let queries = 0;
      const logger: Logger = {
        logQuery: () => {
          queries += 1;
        },
        logQueryError: () => undefined,
        logQuerySlow: () => undefined,
        logSchemaBuild: () => undefined,
        logMigration: () => undefined,
        log: () => undefined,
      };
      const counted = await new DataSource({
        ...db.options,
        logging: ['query'],
        logger,
      }).initialize();
      // Connecting runs TypeORM's own setup queries through the same logger.
      // They are not the search's round trips, so the count starts here.
      queries = 0;
      try {
        const service = new AvailabilityService(
          new AvailabilityRepository(counted),
          new FixedClock(NOW),
          noopMetrics(),
        );
        await service.search({
          dealershipId: fx.dealershipId,
          serviceTypeCode: 'INTERIM_SERVICE',
          from,
          to,
        });
        return queries;
      } finally {
        // Its own pool, so destroying it leaves the suite's connections alone.
        await counted.destroy();
      }
    };

    it('costs the same for a week as for an hour', async () => {
      const oneHour = await countingSearch(at('09:00'), at('10:00'));
      const oneWeek = await countingSearch(at('00:00'), new Date(`2026-03-10T00:00:00Z`));

      // The naive read path asks the database once per candidate start. This one
      // fetches the window and subtracts in memory, so the two are equal.
      expect(oneWeek).toBe(oneHour);
      expect(oneHour).toBeLessThanOrEqual(9);
    });
  });

  describe('bounds and scope', () => {
    it('refuses a window wider than policy allows', async () => {
      await expect(
        search({ from: at('08:00'), to: new Date('2026-06-01T08:00:00Z') }),
      ).rejects.toMatchObject({ code: 'availability-window-too-wide' });
    });

    it('refuses a window that ends before it starts', async () => {
      await expect(search({ from: at('10:00'), to: at('09:00') })).rejects.toMatchObject({
        code: 'invalid-time-slot',
      });
    });

    it('F3 · refuses to read another dealership’s diary', async () => {
      await expect(search({ principalDealershipId: fx.otherDealershipId })).rejects.toMatchObject({
        code: 'dealership-scope-violation',
      });
    });

    it('never offers a slot inside the booking lead time', async () => {
      const sameDay = await availability.search({
        dealershipId: fx.dealershipId,
        serviceTypeCode: 'INTERIM_SERVICE',
        from: new Date('2026-03-02T08:00:00Z'),
        to: new Date('2026-03-02T18:00:00Z'),
      });

      // NOW is 08:00 on the 2nd and the lead time is two hours.
      for (const slot of sameDay.slots) {
        expect(new Date(slot.startsAt).getTime()).toBeGreaterThanOrEqual(
          new Date('2026-03-02T10:00:00Z').getTime(),
        );
      }
    });
  });
});
