import type { AppointmentStatus } from '@modules/appointment/domain/appointment-status.js';
import type {
  CandidatePair,
  ResourceCandidate,
} from '@modules/appointment/domain/assignment-strategy.js';
import type { AppointmentView } from '@modules/appointment/dtos/appointment.dto.js';
import type { ServiceContext, ServiceTypeSpec } from '@modules/availability/availability.types.js';

/* ── commands ─────────────────────────────────────────────────────────────── */

export interface BookAppointmentCommand {
  principalDealershipId?: string;
  idempotencyKey: string;
  dealershipId: string;
  vin: string;
  serviceTypeCode: string;
  desiredStart: Date;
  preferredTechnicianId?: string;
  notes?: string;
}

export interface RescheduleAppointmentCommand {
  principalDealershipId?: string;
  appointmentId: string;
  desiredStart: Date;
  preferredTechnicianId?: string;
  notes?: string;
}

export interface CancelAppointmentCommand {
  principalDealershipId?: string;
  appointmentId: string;
  reason?: string;
}

export interface BookingResult {
  appointment: AppointmentView;
  /** True when an Idempotency-Key replayed an earlier booking; nothing was created. */
  replayed: boolean;
}

export interface RescheduleResult {
  appointment: AppointmentView;
  movedFrom: { serviceStartsAt: string; serviceEndsAt: string };
}

/* ── repository shapes ────────────────────────────────────────────────────── */

/** The vehicle being booked and the customer it belongs to. */
export interface VehicleOwner {
  vehicle: { id: string; vin: string; make: string; model: string };
  customer: { id: string; fullName: string; dealershipId: string };
}

export type BookingContext = ServiceContext & VehicleOwner;

/** A stored appointment and the service type it was booked for. */
export interface LoadedAppointment {
  record: AppointmentRecord;
  serviceType: ServiceTypeSpec;
}

/** The stored appointment, as the lifecycle operations need it. */
export interface AppointmentRecord {
  id: string;
  dealershipId: string;
  status: AppointmentStatus;
  customerId: string;
  vehicleId: string;
  serviceTypeId: string;
  technicianId: string;
  serviceBayId: string;
  serviceStartsAt: Date;
  serviceEndsAt: Date;
}

/**
 * Both pools matter. `pool` is everyone with the skill or capability at all;
 * `available` is those free for this slot. An empty pool is a permanent answer —
 * the dealership cannot do this job — while an empty `available` means "not then",
 * and the two deserve different status codes.
 */
export interface CandidatePools {
  technicians: { pool: number; available: ResourceCandidate[] };
  bays: { pool: number; available: ResourceCandidate[] };
}

export interface FindCandidatesInput {
  dealershipId: string;
  blockingRange: string;
  dayRange: string;
  requiredSkills: string[];
  requiredCapabilities: string[];
  /**
   * A rescheduling appointment must not be counted as blocking its own move.
   * The database agrees — an UPDATE is checked against other rows only — so
   * without this the advisory read would be stricter than the write.
   */
  excludeAppointmentId?: string;
}

export interface CreateAppointmentInput {
  idempotencyKey: string;
  requestFingerprint: string;
  pairs: CandidatePair[];
  dealershipId: string;
  customerId: string;
  vehicleId: string;
  serviceTypeId: string;
  serviceStartsAt: Date;
  serviceEndsAt: Date;
  blockingRange: string;
  notes?: string;
}

export type CreateAppointmentOutcome =
  | { kind: 'created'; appointment: AppointmentView }
  | { kind: 'replayed'; body: AppointmentView }
  | { kind: 'exhausted' };

export interface RescheduleAppointmentInput {
  appointmentId: string;
  dealershipId: string;
  vehicleId: string;
  pairs: CandidatePair[];
  serviceStartsAt: Date;
  serviceEndsAt: Date;
  blockingRange: string;
  notes?: string;
  movedFrom: { serviceStartsAt: Date; serviceEndsAt: Date };
}

export type RescheduleAppointmentOutcome =
  { kind: 'rescheduled'; appointment: AppointmentView } | { kind: 'exhausted' };
