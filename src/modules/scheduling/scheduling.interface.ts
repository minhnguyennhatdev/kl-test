import type { OpeningSchedule } from '@modules/scheduling/domain/opening-hours.js';
import type { CandidatePair, ResourceCandidate } from '@modules/scheduling/domain/assignment-strategy.js';
import type { AppointmentView } from '@modules/scheduling/dtos/appointment.dto.js';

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

export interface BookingResult {
  appointment: AppointmentView;
  /** True when an Idempotency-Key replayed an earlier booking; nothing was created. */
  replayed: boolean;
}

export interface IBookingService {
  book(command: BookAppointmentCommand): Promise<BookingResult>;
  findById(dealershipId: string, appointmentId: string): Promise<AppointmentView>;
}

export const IBookingService = Symbol('IBookingService');

export interface BookingContext {
  dealership: { id: string; timezone: string; turnaroundBufferMinutes: number };
  schedule: OpeningSchedule;
  serviceType: {
    id: string;
    code: string;
    name: string;
    durationMinutes: number;
    requiredSkills: string[];
    requiredCapabilities: string[];
  };
  vehicle: { id: string; vin: string; make: string; model: string };
  customer: { id: string; fullName: string; dealershipId: string };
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

export interface IAppointmentRepository {
  loadContext(input: {
    dealershipId: string;
    vin: string;
    serviceTypeCode: string;
  }): Promise<BookingContext>;

  findCandidates(input: FindCandidatesInput): Promise<CandidatePools>;

  createAppointment(input: CreateAppointmentInput): Promise<CreateAppointmentOutcome>;

  findView(dealershipId: string, appointmentId: string): Promise<AppointmentView | undefined>;
}

export const IAppointmentRepository = Symbol('IAppointmentRepository');
