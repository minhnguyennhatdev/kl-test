import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CHECK_VIOLATION,
  DEADLOCK_DETECTED,
  EXCLUSION_VIOLATION,
  addVehicle,
  at,
  createFixtures,
  insertAppointment,
  type Fixtures,
} from '@tests/support/fixtures.js';
import { startTestDatabase, truncateBookings, type TestDatabase } from '@tests/support/postgres.js';

/**
 * M1 — the foundation.
 *
 * These tests contain no application code on purpose. They assert that the
 * database by itself cannot hold a double-booked workshop. Everything built on
 * top is an optimiser: it chooses which technician and bay to try, but it can
 * never produce an invalid state, from any code path or replica.
 */
describe('appointment overlap invariants', () => {
  let db: TestDatabase;
  let fx: Fixtures;

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createFixtures(db.pool);
  });

  afterAll(async () => {
    await db.stop();
  });

  afterEach(async () => {
    await truncateBookings(db.pool);
  });

  const nine = at('2026-03-03T09:00:00Z');
  const ten = at('2026-03-03T10:00:00Z');
  const eleven = at('2026-03-03T11:00:00Z');
  const halfPastNine = at('2026-03-03T09:30:00Z');
  const halfPastTen = at('2026-03-03T10:30:00Z');

  async function expectRejected(promise: Promise<unknown>, code: string) {
    await expect(promise).rejects.toMatchObject({ code });
  }

  it('A4 · accepts back-to-back bookings for one technician', async () => {
    await insertAppointment(db.pool, fx, { start: nine, end: ten });
    await insertAppointment(db.pool, fx, {
      start: ten,
      end: eleven,
      vehicleId: fx.otherVehicleId,
    });

    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM appointment');
    expect(rows[0].n).toBe(2);
  });

  it('rejects an overlapping booking for the same technician', async () => {
    await insertAppointment(db.pool, fx, { start: nine, end: ten });

    await expectRejected(
      insertAppointment(db.pool, fx, {
        start: halfPastNine,
        end: halfPastTen,
        serviceBayId: fx.otherBayId,
        vehicleId: fx.otherVehicleId,
      }),
      EXCLUSION_VIOLATION,
    );
  });

  it('B3 · rejects a booking whose tail runs into an existing one', async () => {
    await insertAppointment(db.pool, fx, { start: ten, end: eleven });

    // 09:30 is free; the hour it needs is not.
    await expectRejected(
      insertAppointment(db.pool, fx, {
        start: halfPastNine,
        end: halfPastTen,
        serviceBayId: fx.otherBayId,
        vehicleId: fx.otherVehicleId,
      }),
      EXCLUSION_VIOLATION,
    );
  });

  it('rejects an overlapping booking for the same bay', async () => {
    await insertAppointment(db.pool, fx, { start: nine, end: ten });

    await expectRejected(
      insertAppointment(db.pool, fx, {
        start: halfPastNine,
        end: halfPastTen,
        technicianId: fx.otherTechnicianId,
        vehicleId: fx.otherVehicleId,
      }),
      EXCLUSION_VIOLATION,
    );
  });

  it('E3 · rejects the same vehicle in two places at once', async () => {
    await insertAppointment(db.pool, fx, { start: nine, end: ten });

    // Different technician, different bay — and still impossible.
    await expectRejected(
      insertAppointment(db.pool, fx, {
        start: halfPastNine,
        end: halfPastTen,
        technicianId: fx.otherTechnicianId,
        serviceBayId: fx.otherBayId,
      }),
      EXCLUSION_VIOLATION,
    );
  });

  it('B6 · a turnaround buffer blocks a literally adjacent booking', async () => {
    // 09:00-10:00 service, blocked until 10:15 by a 15-minute buffer.
    await insertAppointment(db.pool, fx, {
      start: nine,
      end: ten,
      blockedUntil: at('2026-03-03T10:15:00Z'),
    });

    await expectRejected(
      insertAppointment(db.pool, fx, {
        start: ten,
        end: eleven,
        serviceBayId: fx.otherBayId,
        vehicleId: fx.otherVehicleId,
      }),
      EXCLUSION_VIOLATION,
    );
  });

  it('D1 · cancelling releases the slot', async () => {
    const created = await insertAppointment(db.pool, fx, {
      start: nine,
      end: ten,
    });
    await db.pool.query(`UPDATE appointment SET status = 'CANCELLED' WHERE id = $1`, [
      created.rows[0].id,
    ]);

    await insertAppointment(db.pool, fx, { start: nine, end: ten });

    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM appointment WHERE status <> 'CANCELLED'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('D3 · a no-show keeps its slot', async () => {
    const created = await insertAppointment(db.pool, fx, {
      start: nine,
      end: ten,
    });
    await db.pool.query(`UPDATE appointment SET status = 'NO_SHOW' WHERE id = $1`, [
      created.rows[0].id,
    ]);

    await expectRejected(
      insertAppointment(db.pool, fx, { start: nine, end: ten }),
      EXCLUSION_VIOLATION,
    );
  });

  it('rejects a blocking range that does not cover the service window', async () => {
    await expectRejected(
      db.pool.query(
        `INSERT INTO appointment (
           dealership_id, customer_id, vehicle_id, service_type_id,
           technician_id, service_bay_id, service_starts_at, service_ends_at, slot
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          fx.dealershipId,
          fx.customerId,
          fx.vehicleId,
          fx.serviceTypeId,
          fx.technicianId,
          fx.bayId,
          nine,
          eleven,
          `["${nine.toISOString()}","${ten.toISOString()}")`,
        ],
      ),
      CHECK_VIOLATION,
    );
  });
});

describe('concurrent bookings for the last slot', () => {
  let db: TestDatabase;
  let fx: Fixtures;

  beforeAll(async () => {
    db = await startTestDatabase();
    fx = await createFixtures(db.pool);
  });

  afterAll(async () => {
    await db.stop();
  });

  afterEach(async () => {
    await truncateBookings(db.pool);
  });

  it('B4 · exactly one of twelve simultaneous bookings wins', async () => {
    const start = at('2026-03-04T09:00:00Z');
    const end = at('2026-03-04T10:00:00Z');

    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, () => insertAppointment(db.pool, fx, { start, end })),
    );

    const fulfilled = attempts.filter((a) => a.status === 'fulfilled');
    const rejected = attempts.filter((a) => a.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(11);
    for (const failure of rejected) {
      expect((failure as PromiseRejectedResult).reason).toMatchObject({
        code: EXCLUSION_VIOLATION,
      });
    }

    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM appointment');
    expect(rows[0].n).toBe(1);
  });

  /**
   * Why the write path retries whole transactions, not just candidate pairs.
   *
   * Two bookings that each hold one technician-and-bay pair and then reach for
   * the other's deadlock, and Postgres kills one of them with 40P01. That aborts
   * the entire transaction, so a SAVEPOINT cannot absorb it the way it absorbs a
   * 23P01 — the victim's work is simply gone and has to be done again. It is a
   * lost race, not a server fault, and must never surface as a 500.
   */
  it('G4 · deadlocks when two bookings reach for each other’s resources', async () => {
    const start = at('2026-03-06T09:00:00Z');
    const end = at('2026-03-06T10:00:00Z');
    const third = await addVehicle(db.pool, fx, 'TESTDEADLOCK00001');
    const fourth = await addVehicle(db.pool, fx, 'TESTDEADLOCK00002');

    const first = await db.pool.connect();
    const second = await db.pool.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');

      await insertAppointment(first, fx, { start, end });
      await insertAppointment(second, fx, {
        start,
        end,
        technicianId: fx.otherTechnicianId,
        serviceBayId: fx.otherBayId,
        vehicleId: fx.otherVehicleId,
      });

      // In flight together, each blocking on the other's uncommitted row.
      const outcomes = await Promise.allSettled([
        insertAppointment(first, fx, {
          start,
          end,
          technicianId: fx.otherTechnicianId,
          serviceBayId: fx.otherBayId,
          vehicleId: third,
        }),
        insertAppointment(second, fx, { start, end, vehicleId: fourth }),
      ]);

      const codes = outcomes.map((outcome) =>
        outcome.status === 'rejected' ? (outcome.reason as { code?: string }).code : 'inserted',
      );

      expect(codes).toContain(DEADLOCK_DETECTED);
    } finally {
      await first.query('ROLLBACK').catch(() => undefined);
      await second.query('ROLLBACK').catch(() => undefined);
      first.release();
      second.release();
    }
  });

  it('serialises two open transactions competing for one slot', async () => {
    const start = at('2026-03-05T09:00:00Z');
    const end = at('2026-03-05T10:00:00Z');

    const first = await db.pool.connect();
    const second = await db.pool.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');

      await insertAppointment(first, fx, { start, end });

      // Same technician, different bay and different vehicle, so the technician
      // invariant is the only thing in contention. Postgres blocks this insert
      // on the uncommitted row instead of letting it read stale availability.
      const contender = insertAppointment(second, fx, {
        start,
        end,
        serviceBayId: fx.otherBayId,
        vehicleId: fx.otherVehicleId,
      }).then(
        () => 'inserted' as const,
        (error: { code?: string }) => error.code,
      );

      await first.query('COMMIT');
      expect(await contender).toBe(EXCLUSION_VIOLATION);
      await second.query('ROLLBACK');
    } finally {
      first.release();
      second.release();
    }

    const { rows } = await db.pool.query('SELECT count(*)::int AS n FROM appointment');
    expect(rows[0].n).toBe(1);
  });
});
