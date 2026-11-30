import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import {
  APPOINTMENT_STATUSES,
  type AppointmentStatus,
} from '@modules/appointment/domain/appointment-status.js';

export type { AppointmentStatus };

/**
 * TypeORM entities mapping the tables the SQL migrations create.
 *
 * The schema is owned by `migrations/*.sql`, never by these classes:
 * `synchronize` is off, and the booking invariants (GiST `EXCLUDE`, half-open
 * range checks) are not expressible here at all. An entity only describes the
 * columns so repositories can read and write them; if it disagrees with a
 * migration, the migration wins.
 *
 * Every column names its Postgres type explicitly. That keeps the mapping exact
 * and means nothing depends on `emitDecoratorMetadata`, which the test transform
 * does not emit.
 *
 * `tstzrange` columns are plain strings: Postgres' text form on the way out, a
 * literal from `halfOpenRange()` on the way in.
 */

@Entity({ name: 'dealership' })
export class DealershipEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  timezone: string;

  @Column({ type: 'int', name: 'turnaround_buffer_minutes', default: 0 })
  turnaroundBufferMinutes: number;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;
}

@Entity({ name: 'opening_hours' })
export class OpeningHoursEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  /** ISO-8601: 1 = Monday. */
  @Column({ type: 'smallint' })
  weekday: number;

  @Column({ type: 'time' })
  opens: string;

  @Column({ type: 'time' })
  closes: string;
}

@Entity({ name: 'opening_exception' })
export class OpeningExceptionEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  /** `YYYY-MM-DD`; TypeORM hydrates `date` as a string, not a Date. */
  @Column({ type: 'date', name: 'on_date' })
  onDate: string;

  @Column({ type: 'boolean', name: 'is_closed', default: true })
  isClosed: boolean;

  @Column({ type: 'time', nullable: true })
  opens: string | null;

  @Column({ type: 'time', nullable: true })
  closes: string | null;

  @Column({ type: 'text', nullable: true })
  reason: string | null;
}

@Entity({ name: 'service_type' })
export class ServiceTypeEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  @Column({ type: 'text' })
  code: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'int', name: 'duration_minutes' })
  durationMinutes: number;

  @Column({ type: 'text', array: true, name: 'required_skills' })
  requiredSkills: string[];

  @Column({ type: 'text', array: true, name: 'required_capabilities' })
  requiredCapabilities: string[];
}

@Entity({ name: 'service_bay' })
export class ServiceBayEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text', array: true })
  capabilities: string[];
}

@Entity({ name: 'technician' })
export class TechnicianEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  @Column({ type: 'text', name: 'full_name' })
  fullName: string;

  @Column({ type: 'text', array: true })
  skills: string[];
}

@Entity({ name: 'technician_shift' })
export class TechnicianShiftEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'technician_id' })
  technicianId: string;

  @Column({ type: 'tstzrange' })
  slot: string;
}

@Entity({ name: 'resource_blackout' })
export class ResourceBlackoutEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'technician_id', nullable: true })
  technicianId: string | null;

  @Column({ type: 'uuid', name: 'service_bay_id', nullable: true })
  serviceBayId: string | null;

  @Column({ type: 'tstzrange' })
  slot: string;

  @Column({ type: 'text', nullable: true })
  reason: string | null;
}

@Entity({ name: 'customer' })
export class CustomerEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  @Column({ type: 'text', name: 'full_name' })
  fullName: string;

  @Column({ type: 'text', nullable: true })
  email: string | null;

  @Column({ type: 'text', nullable: true })
  phone: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;
}

@Entity({ name: 'vehicle' })
export class VehicleEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  vin: string;

  @Column({ type: 'uuid', name: 'customer_id' })
  customerId: string;

  @Column({ type: 'text' })
  make: string;

  @Column({ type: 'text' })
  model: string;

  @Column({ type: 'int', name: 'model_year', nullable: true })
  modelYear: number | null;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;
}

@Entity({ name: 'appointment' })
export class AppointmentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'dealership_id' })
  dealershipId: string;

  @Column({ type: 'uuid', name: 'customer_id' })
  customerId: string;

  @Column({ type: 'uuid', name: 'vehicle_id' })
  vehicleId: string;

  @Column({ type: 'uuid', name: 'service_type_id' })
  serviceTypeId: string;

  @Column({ type: 'uuid', name: 'technician_id' })
  technicianId: string;

  @Column({ type: 'uuid', name: 'service_bay_id' })
  serviceBayId: string;

  @Column({ type: 'timestamptz', name: 'service_starts_at' })
  serviceStartsAt: Date;

  @Column({ type: 'timestamptz', name: 'service_ends_at' })
  serviceEndsAt: Date;

  /** The blocking range — service plus turnaround buffer. See ADR 0002. */
  @Column({ type: 'tstzrange' })
  slot: string;

  @Column({
    type: 'enum',
    enum: APPOINTMENT_STATUSES,
    enumName: 'appointment_status',
    default: 'CONFIRMED',
  })
  status: AppointmentStatus;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;

  /** Maintained by the `appointment_set_updated_at` trigger (migration 0006). */
  @Column({ type: 'timestamptz', name: 'updated_at', insert: false, update: false })
  updatedAt: Date;
}

@Entity({ name: 'appointment_event' })
export class AppointmentEventEntity {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ type: 'uuid', name: 'appointment_id' })
  appointmentId: string;

  @Column({ type: 'text', name: 'event_type' })
  eventType: string;

  @Column({ type: 'jsonb', default: {} })
  payload: unknown;

  @Column({ type: 'text', nullable: true })
  actor: string | null;

  @Column({ type: 'timestamptz', name: 'occurred_at', insert: false, update: false })
  occurredAt: Date;
}

@Entity({ name: 'idempotency_key' })
export class IdempotencyKeyEntity {
  @PrimaryColumn({ type: 'text' })
  key: string;

  @Column({ type: 'text', name: 'request_fingerprint' })
  requestFingerprint: string;

  @Column({ type: 'text', default: 'IN_FLIGHT' })
  state: 'IN_FLIGHT' | 'COMPLETED';

  @Column({ type: 'int', name: 'response_status', nullable: true })
  responseStatus: number | null;

  @Column({ type: 'jsonb', name: 'response_body', nullable: true })
  responseBody: unknown;

  @Column({ type: 'uuid', name: 'appointment_id', nullable: true })
  appointmentId: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt: Date | null;
}

@Entity({ name: 'outbox' })
export class OutboxEntity {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ type: 'text' })
  topic: string;

  @Column({ type: 'jsonb' })
  payload: unknown;

  @Column({ type: 'timestamptz', name: 'created_at', insert: false, update: false })
  createdAt: Date;

  @Column({ type: 'timestamptz', name: 'published_at', nullable: true })
  publishedAt: Date | null;
}

export const ENTITIES = [
  DealershipEntity,
  OpeningHoursEntity,
  OpeningExceptionEntity,
  ServiceTypeEntity,
  ServiceBayEntity,
  TechnicianEntity,
  TechnicianShiftEntity,
  ResourceBlackoutEntity,
  CustomerEntity,
  VehicleEntity,
  AppointmentEntity,
  AppointmentEventEntity,
  IdempotencyKeyEntity,
  OutboxEntity,
];
