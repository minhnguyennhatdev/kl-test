import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AvailabilityServiceImplement } from '@modules/scheduling/implements/availability-service.implement.js';
import type { BookingServiceImplement } from '@modules/scheduling/implements/booking-service.implement.js';
import {
  NOW,
  type SchedulingFixtures,
  TEST_DAY,
  at,
  createSchedulingFixtures,
} from '@tests/support/scheduling-fixtures.js';
import { type TestDatabase, startTestDatabase, truncateBookings } from '@tests/support/postgres.js';
import { schedulingServices } from '@tests/support/scheduling-services.js';

/**
 * Offset paging over both list endpoints. The interesting cases are the ones
 * where the page and the count can disagree: a window past the end still has to
 * report a total, and a filtered count must describe the filter rather than the
 * table.
 */
describe('paging the lists', () => {
  let db: TestDatabase;
  let fx: SchedulingFixtures;
  let availability: AvailabilityServiceImplement;
  let booking: BookingServiceImplement;

  const WHOLE_DAY = { from: at('00:00'), to: new Date(`${TEST_DAY}T23:59:00Z`) };

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createSchedulingFixtures(db.pool);
    ({ availability, booking } = schedulingServices(db.db, NOW));
  });

  afterAll(async () => {
    await db.stop();
  });

  afterEach(async () => {
    await truncateBookings(db.pool);
  });

  const search = (overrides: Record<string, unknown> = {}) =>
    availability.search({
      dealershipId: fx.dealershipId,
      serviceTypeCode: 'INTERIM_SERVICE',
      ...WHOLE_DAY,
      ...overrides,
    });

  describe('availability', () => {
    it('caps the page but counts the window', async () => {
      const everything = await search({ limit: 200 });
      const firstPage = await search({ limit: 3 });

      expect(everything.slots.length).toBeGreaterThan(3);
      expect(firstPage.slots).toHaveLength(3);
      expect(firstPage.page).toEqual({
        limit: 3,
        offset: 0,
        total: everything.slots.length,
      });
    });

    it('walks the window without gaps or repeats', async () => {
      const everything = await search({ limit: 200 });
      const [first, second] = await Promise.all([
        search({ limit: 4, offset: 0 }),
        search({ limit: 4, offset: 4 }),
      ]);

      expect([...first.slots, ...second.slots]).toEqual(everything.slots.slice(0, 8));
    });

    it('answers an offset past the end with an empty page, not a short one', async () => {
      const everything = await search({ limit: 200 });
      const beyond = await search({ limit: 10, offset: everything.slots.length + 10 });

      expect(beyond.slots).toEqual([]);
      expect(beyond.page.total).toBe(everything.slots.length);
    });
  });

  describe('the workshop day', () => {
    const book = (vin: string, time: string) =>
      booking.book({
        idempotencyKey: randomUUID(),
        dealershipId: fx.dealershipId,
        vin,
        serviceTypeCode: 'INTERIM_SERVICE',
        desiredStart: at(time),
      });

    const list = (filter: Record<string, unknown> = {}) =>
      booking.list(fx.dealershipId, {
        limit: 50,
        offset: 0,
        ...filter,
      } as Parameters<BookingServiceImplement['list']>[1]);

    // Four one-hour appointments, one per vehicle, an hour apart: no two overlap,
    // so none of them can lose a race and the order is the start order.
    const fill = async () => {
      for (const [index, time] of ['09:00', '10:00', '11:00', '12:00'].entries()) {
        await book(fx.vins[index], time);
      }
    };

    it('pages in start order and counts the whole filter', async () => {
      await fill();

      const first = await list({ limit: 2, offset: 0 });
      const second = await list({ limit: 2, offset: 2 });

      expect(first.appointments.map((a) => a.serviceStartsAt)).toEqual([
        at('09:00').toISOString(),
        at('10:00').toISOString(),
      ]);
      expect(second.appointments.map((a) => a.serviceStartsAt)).toEqual([
        at('11:00').toISOString(),
        at('12:00').toISOString(),
      ]);
      expect(first.page).toEqual({ limit: 2, offset: 0, total: 4 });
      expect(second.page.total).toBe(4);
    });

    it('counts the filter, not the table', async () => {
      await fill();

      const mine = await list({ limit: 1, vin: fx.vins[0] });

      expect(mine.appointments).toHaveLength(1);
      expect(mine.page.total).toBe(1);
    });

    it('still reports the total when the page is past the end', async () => {
      await fill();

      const beyond = await list({ limit: 2, offset: 10 });

      expect(beyond.appointments).toEqual([]);
      expect(beyond.page.total).toBe(4);
    });
  });
});
