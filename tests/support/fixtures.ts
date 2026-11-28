import pg from 'pg';
import { halfOpenRange } from '@databases/postgres/range.js';
import type { AppointmentStatus } from '@databases/postgres/entities.js';

export interface Fixtures {
  dealershipId: string;
  technicianId: string;
  otherTechnicianId: string;
  bayId: string;
  otherBayId: string;
  customerId: string;
  vehicleId: string;
  otherVehicleId: string;
  serviceTypeId: string;
}

type Executor = Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'>;

async function one<T extends Record<string, unknown>>(
  executor: Executor,
  sql: string,
  params: unknown[],
): Promise<T> {
  const { rows } = await executor.query<T>(sql, params);
  const row = rows[0];
  if (!row) throw new Error(`Expected a row from: ${sql}`);
  return row;
}

export async function createFixtures(pool: pg.Pool): Promise<Fixtures> {
  const dealership = await one<{ id: string }>(
    pool,
    `INSERT INTO dealership (name, timezone) VALUES ($1, $2) RETURNING id`,
    ['Test Motors', 'Europe/London'],
  );
  const dealershipId = dealership.id;

  const technician = await one<{ id: string }>(
    pool,
    `INSERT INTO technician (dealership_id, full_name, skills) VALUES ($1, $2, $3) RETURNING id`,
    [dealershipId, 'Dave Okafor', ['GENERAL']],
  );
  const otherTechnician = await one<{ id: string }>(
    pool,
    `INSERT INTO technician (dealership_id, full_name, skills) VALUES ($1, $2, $3) RETURNING id`,
    [dealershipId, 'Priya Raman', ['GENERAL']],
  );
  const bay = await one<{ id: string }>(
    pool,
    `INSERT INTO service_bay (dealership_id, name, capabilities) VALUES ($1, $2, $3) RETURNING id`,
    [dealershipId, 'Bay 1', ['LIFT']],
  );
  const otherBay = await one<{ id: string }>(
    pool,
    `INSERT INTO service_bay (dealership_id, name, capabilities) VALUES ($1, $2, $3) RETURNING id`,
    [dealershipId, 'Bay 2', ['LIFT']],
  );
  const customer = await one<{ id: string }>(
    pool,
    `INSERT INTO customer (dealership_id, full_name) VALUES ($1, $2) RETURNING id`,
    [dealershipId, 'Margaret Hale'],
  );
  const vehicle = await one<{ id: string }>(
    pool,
    `INSERT INTO vehicle (vin, customer_id, make, model) VALUES ($1, $2, $3, $4) RETURNING id`,
    ['WVWZZZ1KZAW000001', customer.id, 'Volkswagen', 'Golf'],
  );
  const otherVehicle = await one<{ id: string }>(
    pool,
    `INSERT INTO vehicle (vin, customer_id, make, model) VALUES ($1, $2, $3, $4) RETURNING id`,
    ['W0LXXXBEN00000004', customer.id, 'Vauxhall', 'Corsa'],
  );
  const serviceType = await one<{ id: string }>(
    pool,
    `INSERT INTO service_type (dealership_id, code, name, duration_minutes, required_skills, required_capabilities)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [dealershipId, 'INTERIM_SERVICE', 'Interim service', 60, ['GENERAL'], ['LIFT']],
  );

  return {
    dealershipId,
    technicianId: technician.id,
    otherTechnicianId: otherTechnician.id,
    bayId: bay.id,
    otherBayId: otherBay.id,
    customerId: customer.id,
    vehicleId: vehicle.id,
    otherVehicleId: otherVehicle.id,
    serviceTypeId: serviceType.id,
  };
}

export interface BookingInput {
  start: Date;
  end: Date;
  /** Blocking range end, when a turnaround buffer extends past the service. */
  blockedUntil?: Date;
  technicianId?: string;
  serviceBayId?: string;
  vehicleId?: string;
  status?: AppointmentStatus;
}

export function insertAppointment(
  executor: Executor,
  fixtures: Fixtures,
  input: BookingInput,
): Promise<pg.QueryResult<{ id: string }>> {
  const slot = halfOpenRange(input.start, input.blockedUntil ?? input.end);
  return executor.query<{ id: string }>(
    `INSERT INTO appointment (
       dealership_id, customer_id, vehicle_id, service_type_id,
       technician_id, service_bay_id,
       service_starts_at, service_ends_at, slot, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      fixtures.dealershipId,
      fixtures.customerId,
      input.vehicleId ?? fixtures.vehicleId,
      fixtures.serviceTypeId,
      input.technicianId ?? fixtures.technicianId,
      input.serviceBayId ?? fixtures.bayId,
      input.start,
      input.end,
      slot,
      input.status ?? 'CONFIRMED',
    ],
  );
}

export const at = (iso: string): Date => new Date(iso);

/** Registers one more vehicle to the fixture customer, and returns its id. */
export async function addVehicle(pool: pg.Pool, fixtures: Fixtures, vin: string): Promise<string> {
  const row = await one<{ id: string }>(
    pool,
    `INSERT INTO vehicle (vin, customer_id, make, model) VALUES ($1,$2,$3,$4) RETURNING id`,
    [vin, fixtures.customerId, 'Seat', 'Leon'],
  );
  return row.id;
}

/** Postgres error code for an exclusion-constraint violation. */
export const EXCLUSION_VIOLATION = '23P01';
export const CHECK_VIOLATION = '23514';
export const DEADLOCK_DETECTED = '40P01';
