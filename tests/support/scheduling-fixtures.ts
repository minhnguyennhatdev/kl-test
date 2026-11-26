import type pg from 'pg';
import { halfOpenRange } from '@databases/postgres/range.js';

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
  vins: string[];
  foreignVin: string;
}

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

  const technician = async (name: string, skills: string[]) => {
    const row = await insert<{ id: string }>(
      pool,
      'INSERT INTO technician (dealership_id, full_name, skills) VALUES ($1,$2,$3) RETURNING id',
      [dealership.id, name, skills],
    );
    await pool.query('INSERT INTO technician_shift (technician_id, slot) VALUES ($1,$2)', [
      row.id,
      halfOpenRange(at('08:00'), at('18:00')),
    ]);
    return row.id;
  };

  const dave = await technician('Dave Okafor', ['GENERAL']);
  const priya = await technician('Priya Raman', ['GENERAL']);
  // EV only: keeps the GENERAL pool at exactly two, so it can be exhausted.
  const evan = await technician('Evan Bello', ['EV_HV']);

  const bay = async (name: string, capabilities: string[]) =>
    (
      await insert<{ id: string }>(
        pool,
        'INSERT INTO service_bay (dealership_id, name, capabilities) VALUES ($1,$2,$3) RETURNING id',
        [dealership.id, name, capabilities],
      )
    ).id;

  const bayOne = await bay('Bay 1', ['LIFT']);
  const bayTwo = await bay('Bay 2', ['LIFT']);
  const bayEv = await bay('Bay 3 — EV', ['LIFT', 'EV_CHARGER']);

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

  const interim = await serviceType('INTERIM_SERVICE', 'Interim service', 60, ['GENERAL'], ['LIFT']);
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

  const vins: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const vin = `TESTVIN00000000${index}`;
    await pool.query(
      'INSERT INTO vehicle (vin, customer_id, make, model) VALUES ($1,$2,$3,$4)',
      [vin, customer.id, 'Volkswagen', 'Golf'],
    );
    vins.push(vin);
  }

  const foreignVin = 'FOREIGNVIN000001';
  await pool.query('INSERT INTO vehicle (vin, customer_id, make, model) VALUES ($1,$2,$3,$4)', [
    foreignVin,
    foreignCustomer.id,
    'Ford',
    'Focus',
  ]);

  return {
    dealershipId: dealership.id,
    otherDealershipId: other.id,
    technicians: { dave, priya, evan },
    bays: { one: bayOne, two: bayTwo, ev: bayEv },
    serviceTypes: { interim, evBattery, bodywork, paint },
    customerId: customer.id,
    vins,
    foreignVin,
  };
}

/** Occupies a technician and a bay, the way a committed booking would. */
export async function occupy(
  pool: pg.Pool,
  fx: SchedulingFixtures,
  input: { technicianId: string; serviceBayId: string; vin: string; from: Date; to: Date },
): Promise<void> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM vehicle WHERE vin = $1', [
    input.vin,
  ]);
  await pool.query(
    `INSERT INTO appointment (dealership_id, customer_id, vehicle_id, service_type_id,
                              technician_id, service_bay_id, service_starts_at, service_ends_at, slot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      fx.dealershipId,
      fx.customerId,
      rows[0].id,
      fx.serviceTypes.interim,
      input.technicianId,
      input.serviceBayId,
      input.from,
      input.to,
      halfOpenRange(input.from, input.to),
    ],
  );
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
