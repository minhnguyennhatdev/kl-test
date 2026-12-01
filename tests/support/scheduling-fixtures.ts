import type pg from 'pg';
import { halfOpenRange } from '@databases/postgres/range.js';
import type { AppointmentStatus } from '@modules/appointment/domain/appointment-status.js';

/**
 * A small but realistic workshop. Two general technicians and one EV specialist,
 * three bays of which one is EV-equipped, and service types that deliberately
 * include two nobody can do — so "we never could" and "not right now" can be told
 * apart in tests the way they are in the API.
 */
export interface SchedulingFixtures {
  dealershipId: string;
  otherDealershipId: string;
  technicians: { dave: string; priya: string; evan: string };
  bays: { one: string; two: string; ev: string };
  serviceTypes: {
    interim: string;
    evBattery: string;
    bodywork: string;
    paint: string;
  };
  customerId: string;
  vehicleIds: string[];
  foreignVehicleId: string;
}

/**
 * Fixed, ordered ids. The least-loaded strategy breaks a tie on id, so random
 * ids made every equal-load assignment a coin toss and the suite flaky: a test
 * that needed the EV bay left free passed two runs in three. Ordering them keeps
 * the general bays ahead of the specialist one.
 */
export const TECHNICIAN_ID = {
  DAVE: '22222222-0000-0000-0000-000000000001',
  PRIYA: '22222222-0000-0000-0000-000000000002',
  EVAN: '22222222-0000-0000-0000-000000000003',
} as const;

export const BAY_ID = {
  ONE: '33333333-0000-0000-0000-000000000001',
  TWO: '33333333-0000-0000-0000-000000000002',
  EV: '33333333-0000-0000-0000-000000000003',
} as const;

export const TIMEZONE = 'Europe/London';
/** A Tuesday. The dealership is open 08:00-18:00 local, which is UTC in March. */
export const TEST_DAY = '2026-03-03';
export const NOW = new Date('2026-03-02T08:00:00Z');

export const at = (time: string): Date => new Date(`${TEST_DAY}T${time}:00Z`);

async function insert<T extends Record<string, unknown>>(
  pool: pg.Pool,
  sql: string,
  params: unknown[],
): Promise<T> {
  const { rows } = await pool.query<T>(sql, params);
  const row = rows[0];
  if (!row) throw new Error(`Expected a row from: ${sql}`);
  return row;
}

export async function createSchedulingFixtures(pool: pg.Pool): Promise<SchedulingFixtures> {
  const dealership = await insert<{ id: string }>(
    pool,
    'INSERT INTO dealership (name, timezone, turnaround_buffer_minutes) VALUES ($1,$2,$3) RETURNING id',
    ['Keyloop Motors — Reading', TIMEZONE, 0],
  );
  const other = await insert<{ id: string }>(
    pool,
    'INSERT INTO dealership (name, timezone) VALUES ($1,$2) RETURNING id',
    ['Keyloop Motors — Oxford', TIMEZONE],
  );

  for (const weekday of [1, 2, 3, 4, 5]) {
    await pool.query(
      'INSERT INTO opening_hours (dealership_id, weekday, opens, closes) VALUES ($1,$2,$3,$4)',
      [dealership.id, weekday, '08:00', '18:00'],
    );
  }

  const technician = async (id: string, name: string, skills: string[]) => {
    const row = await insert<{ id: string }>(
      pool,
      'INSERT INTO technician (id, dealership_id, full_name, skills) VALUES ($1,$2,$3,$4) RETURNING id',
      [id, dealership.id, name, skills],
    );
    await pool.query('INSERT INTO technician_shift (technician_id, slot) VALUES ($1,$2)', [
      row.id,
      halfOpenRange(at('08:00'), at('18:00')),
    ]);
    return row.id;
  };

  const dave = await technician(TECHNICIAN_ID.DAVE, 'Dave Okafor', ['GENERAL']);
  const priya = await technician(TECHNICIAN_ID.PRIYA, 'Priya Raman', ['GENERAL']);
  // EV only: keeps the GENERAL pool at exactly two, so it can be exhausted.
  const evan = await technician(TECHNICIAN_ID.EVAN, 'Evan Bello', ['EV_HV']);

  const bay = async (id: string, name: string, capabilities: string[]) =>
    (
      await insert<{ id: string }>(
        pool,
        'INSERT INTO service_bay (id, dealership_id, name, capabilities) VALUES ($1,$2,$3,$4) RETURNING id',
        [id, dealership.id, name, capabilities],
      )
    ).id;

  const bayOne = await bay(BAY_ID.ONE, 'Bay 1', ['LIFT']);
  const bayTwo = await bay(BAY_ID.TWO, 'Bay 2', ['LIFT']);
  const bayEv = await bay(BAY_ID.EV, 'Bay 3 — EV', ['LIFT', 'EV_CHARGER']);

  const serviceType = async (
    code: string,
    name: string,
    duration: number,
    skills: string[],
    capabilities: string[],
  ) =>
    (
      await insert<{ id: string }>(
        pool,
        `INSERT INTO service_type (dealership_id, code, name, duration_minutes, required_skills, required_capabilities)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dealership.id, code, name, duration, skills, capabilities],
      )
    ).id;

  const interim = await serviceType(
    'INTERIM_SERVICE',
    'Interim service',
    60,
    ['GENERAL'],
    ['LIFT'],
  );
  const evBattery = await serviceType(
    'EV_BATTERY_HEALTH',
    'EV battery health check',
    120,
    ['EV_HV'],
    ['EV_CHARGER'],
  );
  // Nobody holds BODYWORK: a permanent "we cannot do this".
  const bodywork = await serviceType('BODY_REPAIR', 'Body repair', 60, ['BODYWORK'], ['LIFT']);
  // No bay has a paint booth: also permanent, but for the other reason.
  const paint = await serviceType('PAINT', 'Paint', 60, ['GENERAL'], ['PAINT_BOOTH']);

  const customer = await insert<{ id: string }>(
    pool,
    'INSERT INTO customer (dealership_id, full_name) VALUES ($1,$2) RETURNING id',
    [dealership.id, 'Margaret Hale'],
  );
  const foreignCustomer = await insert<{ id: string }>(
    pool,
    'INSERT INTO customer (dealership_id, full_name) VALUES ($1,$2) RETURNING id',
    [other.id, 'Kwame Osei'],
  );

  // Ids come back in insertion order, not sorted: a test that wants a second
  // vehicle takes vehicleIds[1], and nothing tie-breaks on a vehicle id.
  const vehicleIds: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const vehicle = await insert<{ id: string }>(
      pool,
      'INSERT INTO vehicle (customer_id, make, model) VALUES ($1,$2,$3) RETURNING id',
      [customer.id, 'Volkswagen', 'Golf'],
    );
    vehicleIds.push(vehicle.id);
  }

  const foreignVehicle = await insert<{ id: string }>(
    pool,
    'INSERT INTO vehicle (customer_id, make, model) VALUES ($1,$2,$3) RETURNING id',
    [foreignCustomer.id, 'Ford', 'Focus'],
  );

  return {
    dealershipId: dealership.id,
    otherDealershipId: other.id,
    technicians: { dave, priya, evan },
    bays: { one: bayOne, two: bayTwo, ev: bayEv },
    serviceTypes: { interim, evBattery, bodywork, paint },
    customerId: customer.id,
    vehicleIds,
    foreignVehicleId: foreignVehicle.id,
  };
}

/** Occupies a technician and a bay, the way a committed booking would. */
export async function occupy(
  pool: pg.Pool,
  fx: SchedulingFixtures,
  input: {
    technicianId: string;
    serviceBayId: string;
    vehicleId: string;
    from: Date;
    to: Date;
    status?: AppointmentStatus;
  },
): Promise<string> {
  const inserted = await insert<{ id: string }>(
    pool,
    `INSERT INTO appointment (dealership_id, customer_id, vehicle_id, service_type_id,
                              technician_id, service_bay_id, service_starts_at, service_ends_at,
                              slot, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      fx.dealershipId,
      fx.customerId,
      input.vehicleId,
      fx.serviceTypes.interim,
      input.technicianId,
      input.serviceBayId,
      input.from,
      input.to,
      halfOpenRange(input.from, input.to),
      input.status ?? 'CONFIRMED',
    ],
  );
  return inserted.id;
}

/**
 * Moves an appointment to a status the public API has no route for. The workshop
 * floor drives IN_PROGRESS, COMPLETED and NO_SHOW in a real DMS; the scheduler
 * only has to behave correctly once they happen.
 */
export async function setStatus(
  pool: pg.Pool,
  appointmentId: string,
  status: AppointmentStatus,
): Promise<void> {
  await pool.query('UPDATE appointment SET status = $2 WHERE id = $1', [appointmentId, status]);
}

/** Takes a bay out of service without consuming a technician. */
export async function blackoutBay(
  pool: pg.Pool,
  serviceBayId: string,
  from: Date,
  to: Date,
): Promise<void> {
  await pool.query(
    'INSERT INTO resource_blackout (service_bay_id, slot, reason) VALUES ($1,$2,$3)',
    [serviceBayId, halfOpenRange(from, to), 'maintenance'],
  );
}
