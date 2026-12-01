import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { config } from '@configs/configuration.js';

/**
 * The committed concurrency proof.
 *
 *   npm run race            # against docker compose
 *   RACE_ATTEMPTS=24 npm run race
 *
 * Fires N simultaneous bookings at one slot and checks two things a reviewer
 * should not have to take on trust:
 *
 *   1. exactly as many succeed as the read path said there was capacity for;
 *   2. no technician, bay or vehicle ends up double-booked — asked of the
 *      database directly, not of the service that wrote it.
 *
 * It exits non-zero if either fails, so it is a test, not a demo. The database
 * connection is for setting up distinct vehicles and for the independent audit;
 * the race itself goes over HTTP, through everything a real client touches.
 */

const BASE = process.env.RACE_BASE_URL ?? 'http://localhost:3000';
const ATTEMPTS = Number(process.env.RACE_ATTEMPTS ?? 12);
const SERVICE_TYPE = process.env.RACE_SERVICE_TYPE ?? 'INTERIM_SERVICE';
const KEEP = process.argv.includes('--keep');

interface Slot {
  startsAt: string;
  endsAt: string;
  capacity: number;
}

const pool = new pg.Pool({ connectionString: config.POSTGRES.URI, max: ATTEMPTS + 4 });

async function one<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await pool.query<T>(sql, params);
  if (!rows[0]) throw new Error(`Expected a row from: ${sql}`);
  return rows[0];
}

function iso(date: Date): string {
  return date.toISOString();
}

async function findSlot(dealershipId: string): Promise<Slot> {
  const from = new Date(Date.now() + 24 * 3_600_000);
  const to = new Date(from.getTime() + 6 * 86_400_000);

  const url =
    `${BASE}/${config.PREFIX}/dealerships/${dealershipId}/availability` +
    `?serviceTypeCode=${SERVICE_TYPE}&from=${iso(from)}&to=${iso(to)}`;

  const response = await fetch(url, { headers: { 'x-dealership-id': dealershipId } });
  if (!response.ok) {
    throw new Error(`Availability failed: ${response.status} ${await response.text()}`);
  }

  const body = (await response.json()) as { slots: Slot[] };
  // The busiest slot on offer, so the race has something to contend over.
  const slot = body.slots.sort((a, b) => b.capacity - a.capacity)[0];
  if (!slot) throw new Error('The dealership is offering no slots at all; is it seeded?');
  return slot;
}

async function createRaceVehicles(customerId: string, count: number): Promise<string[]> {
  const vehicleIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const created = await one<{ id: string }>(
      'INSERT INTO vehicle (customer_id, make, model) VALUES ($1,$2,$3) RETURNING id',
      [customerId, 'Test', `Racer ${index + 1}`],
    );
    vehicleIds.push(created.id);
  }
  return vehicleIds;
}

async function book(dealershipId: string, vehicleId: string, startsAt: string) {
  const response = await fetch(`${BASE}/${config.PREFIX}/appointments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      'x-dealership-id': dealershipId,
    },
    body: JSON.stringify({
      dealershipId,
      vehicleId,
      serviceTypeCode: SERVICE_TYPE,
      desiredStart: startsAt,
    }),
  });
  const body = (await response.json()) as { id?: string; type?: string };
  return { status: response.status, id: body.id, type: body.type };
}

async function cleanUp(appointmentIds: string[], vehicleIds: string[]): Promise<void> {
  if (appointmentIds.length > 0) {
    await pool.query('DELETE FROM idempotency_key WHERE appointment_id = ANY($1::uuid[])', [
      appointmentIds,
    ]);
    await pool.query('DELETE FROM appointment_event WHERE appointment_id = ANY($1::uuid[])', [
      appointmentIds,
    ]);
    await pool.query("DELETE FROM outbox WHERE payload->>'appointmentId' = ANY($1::text[])", [
      appointmentIds,
    ]);
    await pool.query('DELETE FROM appointment WHERE id = ANY($1::uuid[])', [appointmentIds]);
  }
  await pool.query('DELETE FROM vehicle WHERE id = ANY($1::uuid[])', [vehicleIds]);
}

async function main(): Promise<number> {
  const dealership = await one<{ id: string }>(
    'SELECT id FROM dealership ORDER BY created_at LIMIT 1',
  );
  const customer = await one<{ id: string }>(
    'SELECT id FROM customer WHERE dealership_id = $1 ORDER BY created_at LIMIT 1',
    [dealership.id],
  );

  const slot = await findSlot(dealership.id);
  const vehicleIds = await createRaceVehicles(customer.id, ATTEMPTS);

  console.log(`\n  ${ATTEMPTS} simultaneous bookings for ${slot.startsAt}`);
  console.log(`  availability says capacity is ${slot.capacity}\n`);

  const started = Date.now();
  const results = await Promise.all(
    vehicleIds.map((vehicleId) => book(dealership.id, vehicleId, slot.startsAt)),
  );
  const elapsed = Date.now() - started;

  const created = results.filter((result) => result.status === 201);
  const refused = results.filter((result) => result.status === 409);
  const other = results.filter((result) => result.status !== 201 && result.status !== 409);

  const reasons = new Map<string, number>();
  for (const result of refused) {
    reasons.set(result.type ?? 'unknown', (reasons.get(result.type ?? 'unknown') ?? 0) + 1);
  }

  console.log(`  201 booked    ${created.length}`);
  console.log(`  409 refused   ${refused.length}`);
  for (const [reason, count] of [...reasons].sort()) {
    console.log(`                  ${count} × ${reason}`);
  }
  if (other.length > 0) {
    console.log(
      `  other         ${other.length} (${[...new Set(other.map((r) => r.status))].join(', ')})`,
    );
  }
  console.log(`  wall clock    ${elapsed} ms\n`);

  // Asked of the database, not of the service that just wrote to it.
  const overlaps = await one<{ n: number }>(`
    SELECT count(*)::int AS n
    FROM appointment a
    JOIN appointment b ON a.id < b.id
    WHERE a.status <> 'CANCELLED' AND b.status <> 'CANCELLED'
      AND a.slot && b.slot
      AND (a.technician_id = b.technician_id
           OR a.service_bay_id = b.service_bay_id
           OR a.vehicle_id = b.vehicle_id)
  `);

  const problems: string[] = [];
  if (created.length !== slot.capacity) {
    problems.push(
      `availability advertised ${slot.capacity} but ${created.length} bookings succeeded`,
    );
  }
  if (overlaps.n !== 0) {
    problems.push(`${overlaps.n} overlapping pairs share a technician, bay or vehicle`);
  }
  if (other.length > 0) {
    problems.push(`${other.length} requests failed with something other than 409`);
  }

  if (!KEEP) {
    await cleanUp(
      created.map((result) => result.id).filter((id): id is string => Boolean(id)),
      vehicleIds,
    );
  }

  if (problems.length > 0) {
    console.log('  FAILED');
    for (const problem of problems) console.log(`    - ${problem}`);
    console.log();
    return 1;
  }

  console.log('  PASSED');
  console.log('    - winners matched the advertised capacity exactly');
  console.log('    - the database holds no double-booked technician, bay or vehicle');
  console.log(`    - ${refused.length} losers were told why, in machine-readable form\n`);
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (error) {
  console.error(`\n  race failed to run: ${String(error)}\n`);
} finally {
  await pool.end();
}

process.exit(code);
