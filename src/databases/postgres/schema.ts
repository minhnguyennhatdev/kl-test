import type { ColumnType, Generated } from 'kysely';
import type { AppointmentStatus } from '@modules/scheduling/domain/appointment-status.js';

export type { AppointmentStatus };

type Timestamp = ColumnType<Date, Date | string, Date | string>;

/**
 * tstzrange. Read back as Postgres' text form `["2026-01-05 09:00:00+00",...)`,
 * written as the same literal — the column type resolves the parameter, so no
 * explicit cast is needed. Build literals with `halfOpenRange()`.
 */
type TsTzRange = ColumnType<string, string, string>;


export interface DealershipTable {
  id: Generated<string>;
  name: string;
  timezone: string;
  turnaround_buffer_minutes: Generated<number>;
  created_at: Generated<Timestamp>;
}

export interface OpeningHoursTable {
  id: Generated<string>;
  dealership_id: string;
  weekday: number;
  opens: string;
  closes: string;
}

export interface OpeningExceptionTable {
  id: Generated<string>;
  dealership_id: string;
  on_date: ColumnType<Date, Date | string, Date | string>;
  is_closed: Generated<boolean>;
  opens: string | null;
  closes: string | null;
  reason: string | null;
}

export interface ServiceTypeTable {
  id: Generated<string>;
  dealership_id: string;
  code: string;
  name: string;
  duration_minutes: number;
  required_skills: Generated<string[]>;
  required_capabilities: Generated<string[]>;
}

export interface ServiceBayTable {
  id: Generated<string>;
  dealership_id: string;
  name: string;
  capabilities: Generated<string[]>;
}

export interface TechnicianTable {
  id: Generated<string>;
  dealership_id: string;
  full_name: string;
  skills: Generated<string[]>;
}

export interface TechnicianShiftTable {
  id: Generated<string>;
  technician_id: string;
  slot: TsTzRange;
}

export interface ResourceBlackoutTable {
  id: Generated<string>;
  technician_id: string | null;
  service_bay_id: string | null;
  slot: TsTzRange;
  reason: string | null;
}

export interface CustomerTable {
  id: Generated<string>;
  dealership_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  created_at: Generated<Timestamp>;
}

export interface VehicleTable {
  id: Generated<string>;
  vin: string;
  customer_id: string;
  make: string;
  model: string;
  model_year: number | null;
  created_at: Generated<Timestamp>;
}

export interface AppointmentTable {
  id: Generated<string>;
  dealership_id: string;
  customer_id: string;
  vehicle_id: string;
  service_type_id: string;
  technician_id: string;
  service_bay_id: string;
  service_starts_at: Timestamp;
  service_ends_at: Timestamp;
  slot: TsTzRange;
  status: Generated<AppointmentStatus>;
  notes: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface AppointmentEventTable {
  id: Generated<number>;
  appointment_id: string;
  event_type: string;
  payload: Generated<unknown>;
  actor: string | null;
  occurred_at: Generated<Timestamp>;
}

export interface IdempotencyKeyTable {
  key: string;
  request_fingerprint: string;
  state: Generated<'IN_FLIGHT' | 'COMPLETED'>;
  response_status: number | null;
  response_body: unknown;
  appointment_id: string | null;
  created_at: Generated<Timestamp>;
  completed_at: Timestamp | null;
}

export interface OutboxTable {
  id: Generated<number>;
  topic: string;
  payload: unknown;
  created_at: Generated<Timestamp>;
  published_at: Timestamp | null;
}

export interface DB {
  dealership: DealershipTable;
  opening_hours: OpeningHoursTable;
  opening_exception: OpeningExceptionTable;
  service_type: ServiceTypeTable;
  service_bay: ServiceBayTable;
  technician: TechnicianTable;
  technician_shift: TechnicianShiftTable;
  resource_blackout: ResourceBlackoutTable;
  customer: CustomerTable;
  vehicle: VehicleTable;
  appointment: AppointmentTable;
  appointment_event: AppointmentEventTable;
  idempotency_key: IdempotencyKeyTable;
  outbox: OutboxTable;
}
