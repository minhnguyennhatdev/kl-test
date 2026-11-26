import { DateTime } from 'luxon';
import pg from 'pg';
import { halfOpenRange } from '../infrastructure/database/range.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

// Fixed ids so demos, cURL examples and the video script stay stable across reseeds.
const ID = {
  dealership: '11111111-1111-1111-1111-111111111111',
  bays: {
    general1: '21111111-0000-0000-0000-000000000001',
    general2: '21111111-0000-0000-0000-000000000002',
    alignment: '21111111-0000-0000-0000-000000000003',
    ev: '21111111-0000-0000-0000-000000000004',
  },
  techs: {
    dave: '31111111-0000-0000-0000-000000000001',
    priya: '31111111-0000-0000-0000-000000000002',
    tomasz: '31111111-0000-0000-0000-000000000003',
    aisha: '31111111-0000-0000-0000-000000000004',
    liam: '31111111-0000-0000-0000-000000000005',
  },
  customers: {
    hale: '41111111-0000-0000-0000-000000000001',
    osei: '41111111-0000-0000-0000-000000000002',
    novak: '41111111-0000-0000-0000-000000000003',
  },
  vehicles: {
    golf: '51111111-0000-0000-0000-000000000001',
    transit: '51111111-0000-0000-0000-000000000002',
    ioniq: '51111111-0000-0000-0000-000000000003',
    corsa: '51111111-0000-0000-0000-000000000004',
  },
};

const TZ = 'Europe/London';
const SHIFT_HORIZON_DAYS = 60;

const pool = new pg.Pool({ connectionString: url });
const client = await pool.connect();

try {
  await client.query('BEGIN');

  await client.query(
    `INSERT INTO dealership (id, name, timezone, turnaround_buffer_minutes)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone`,
    [ID.dealership, 'Keyloop Motors — Reading', TZ, 0],
  );

  await client.query('DELETE FROM opening_hours WHERE dealership_id = $1', [ID.dealership]);
  for (const weekday of [1, 2, 3, 4, 5]) {
    await client.query(
      'INSERT INTO opening_hours (dealership_id, weekday, opens, closes) VALUES ($1, $2, $3, $4)',
      [ID.dealership, weekday, '08:00', '18:00'],
    );
  }
  await client.query(
    'INSERT INTO opening_hours (dealership_id, weekday, opens, closes) VALUES ($1, $2, $3, $4)',
    [ID.dealership, 6, '08:30', '13:00'],
  );
  // Sunday is absent: no row means closed. Scenario C3.
  await client.query(
    `INSERT INTO opening_exception (dealership_id, on_date, is_closed, reason)
     VALUES ($1, $2, true, $3) ON CONFLICT (dealership_id, on_date) DO NOTHING`,
    [ID.dealership, '2026-12-25', 'Christmas Day'],
  );

  const bays: Array<[string, string, string[]]> = [
    [ID.bays.general1, 'Bay 1 — General', ['LIFT']],
    [ID.bays.general2, 'Bay 2 — General', ['LIFT']],
    [ID.bays.alignment, 'Bay 3 — Alignment', ['LIFT', 'ALIGNMENT_RIG']],
    [ID.bays.ev, 'Bay 4 — EV', ['LIFT', 'EV_CHARGER', 'HV_SAFE_ZONE']],
  ];
  for (const [id, name, capabilities] of bays) {
    await client.query(
      `INSERT INTO service_bay (id, dealership_id, name, capabilities) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET capabilities = EXCLUDED.capabilities`,
      [id, ID.dealership, name, capabilities],
    );
  }

  const technicians: Array<[string, string, string[]]> = [
    [ID.techs.dave, 'Dave Okafor', ['GENERAL', 'DIAGNOSTICS']],
    [ID.techs.priya, 'Priya Raman', ['GENERAL', 'MOT']],
    [ID.techs.tomasz, 'Tomasz Nowak', ['GENERAL', 'ALIGNMENT']],
    [ID.techs.aisha, 'Aisha Bello', ['GENERAL', 'DIAGNOSTICS', 'EV_HV']],
    [ID.techs.liam, 'Liam Doyle', ['GENERAL']],
  ];
  for (const [id, fullName, skills] of technicians) {
    await client.query(
      `INSERT INTO technician (id, dealership_id, full_name, skills) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET skills = EXCLUDED.skills`,
      [id, ID.dealership, fullName, skills],
    );
  }

  const serviceTypes: Array<[string, string, number, string[], string[]]> = [
    ['INTERIM_SERVICE', 'Interim service', 60, ['GENERAL'], ['LIFT']],
    ['FULL_SERVICE', 'Full service', 120, ['GENERAL'], ['LIFT']],
    ['MOT', 'MOT test', 45, ['MOT'], ['LIFT']],
    ['DIAGNOSTIC', 'Diagnostic investigation', 90, ['DIAGNOSTICS'], ['LIFT']],
    ['WHEEL_ALIGNMENT', 'Four-wheel alignment', 60, ['ALIGNMENT'], ['ALIGNMENT_RIG']],
    ['EV_BATTERY_HEALTH', 'EV battery health check', 120, ['EV_HV'], ['EV_CHARGER', 'HV_SAFE_ZONE']],
  ];
  for (const [code, name, duration, skills, capabilities] of serviceTypes) {
    await client.query(
      `INSERT INTO service_type (dealership_id, code, name, duration_minutes, required_skills, required_capabilities)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (dealership_id, code) DO UPDATE
         SET duration_minutes = EXCLUDED.duration_minutes,
             required_skills = EXCLUDED.required_skills,
             required_capabilities = EXCLUDED.required_capabilities`,
      [ID.dealership, code, name, duration, skills, capabilities],
    );
  }

  const customers: Array<[string, string, string]> = [
    [ID.customers.hale, 'Margaret Hale', 'margaret.hale@example.com'],
    [ID.customers.osei, 'Kwame Osei', 'kwame.osei@example.com'],
    [ID.customers.novak, 'Elena Novak', 'elena.novak@example.com'],
  ];
  for (const [id, fullName, email] of customers) {
    await client.query(
      `INSERT INTO customer (id, dealership_id, full_name, email) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING`,
      [id, ID.dealership, fullName, email],
    );
  }

  const vehicles: Array<[string, string, string, string, string, number]> = [
    [ID.vehicles.golf, 'WVWZZZ1KZAW000001', ID.customers.hale, 'Volkswagen', 'Golf', 2019],
    [ID.vehicles.transit, 'WF0XXXTTGXKA00002', ID.customers.hale, 'Ford', 'Transit', 2021],
    [ID.vehicles.ioniq, 'KMHC851HFNU000003', ID.customers.osei, 'Hyundai', 'Ioniq 5', 2023],
    [ID.vehicles.corsa, 'W0LXXXBEN00000004', ID.customers.novak, 'Vauxhall', 'Corsa', 2018],
  ];
  for (const [id, vin, customerId, make, model, year] of vehicles) {
    await client.query(
      `INSERT INTO vehicle (id, vin, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (vin) DO NOTHING`,
      [id, vin, customerId, make, model, year],
    );
  }

  // Shifts are materialised ranges, not recurrence rules (ASM in migration 0002).
  // Built from dealership-local wall-clock times so a DST change shifts the UTC
  // instants rather than the technician's working day.
  const techIds = Object.values(ID.techs);
  await client.query(
    'DELETE FROM technician_shift WHERE technician_id = ANY($1::uuid[])',
    [techIds],
  );
  const today = DateTime.now().setZone(TZ).startOf('day');
  let shiftCount = 0;
  for (let offset = 0; offset < SHIFT_HORIZON_DAYS; offset += 1) {
    const day = today.plus({ days: offset });
    if (day.weekday === 7) continue;
    const saturday = day.weekday === 6;
    const opens = day.set({ hour: saturday ? 8 : 8, minute: saturday ? 30 : 0 });
    const closes = day.set({ hour: saturday ? 13 : 18, minute: 0 });
    for (const technicianId of techIds) {
      // Only Liam and Priya cover Saturdays.
      if (saturday && technicianId !== ID.techs.liam && technicianId !== ID.techs.priya) continue;
      await client.query(
        'INSERT INTO technician_shift (technician_id, slot) VALUES ($1, $2)',
        [technicianId, halfOpenRange(opens.toJSDate(), closes.toJSDate())],
      );
      shiftCount += 1;
    }
  }

  await client.query('COMMIT');
  console.log(
    `Seeded: 1 dealership, ${bays.length} bays, ${technicians.length} technicians, ` +
      `${serviceTypes.length} service types, ${vehicles.length} vehicles, ${shiftCount} shifts.`,
  );
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
