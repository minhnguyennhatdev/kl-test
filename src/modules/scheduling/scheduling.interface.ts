import type { AppointmentStatus } from '@modules/scheduling/domain/appointment-status.js';
import type {
  CandidatePair,
  ResourceCandidate,
} from '@modules/scheduling/domain/assignment-strategy.js';
import type { ResourceCalendar } from '@modules/scheduling/domain/availability.js';
import type { OpeningSchedule } from '@modules/scheduling/domain/opening-hours.js';
import type {
  AppointmentList,
  AppointmentView,
} from '@modules/scheduling/dtos/appointment.dto.js';
import type {
  AvailabilitySlotView,
  AvailabilityView,
} from '@modules/scheduling/dtos/availability.dto.js';
import type { ListAppointmentsDto } from '@modules/scheduling/dtos/list-appointments.dto.js';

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

/* ── services ─────────────────────────────────────────────────────────────── */

export interface IBookingService {
  book(command: BookAppointmentCommand): Promise<BookingResult>;
  reschedule(command: RescheduleAppointmentCommand): Promise<RescheduleResult>;
  cancel(command: CancelAppointmentCommand): Promise<AppointmentView>;
  findById(dealershipId: string, appointmentId: string): Promise<AppointmentView>;
  list(dealershipId: string, filter: ListAppointmentsDto): Promise<AppointmentList>;
}

export const IBookingService = Symbol('IBookingService');

export interface AvailabilitySearch {
  principalDealershipId?: string;
  dealershipId: string;
  serviceTypeCode: string;
  from: Date;
  to: Date;
  granularityMinutes?: number;
  limit?: number;
  offset?: number;
}

export interface NearestSearch {
  dealershipId: string;
  serviceTypeCode: string;
  around: Date;
  count: number;
}

export interface IAvailabilityService {
  search(query: AvailabilitySearch): Promise<AvailabilityView>;
  /** Nearest bookable starts to a desired time. Used to enrich a 409 (ASM-3). */
  nearest(query: NearestSearch): Promise<AvailabilitySlotView[]>;
}

export const IAvailabilityService = Symbol('IAvailabilityService');

/* ── repository contracts ─────────────────────────────────────────────────── */

/** Everything about the dealership and the job, with no vehicle attached. */
export interface ServiceContext {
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
}

export interface BookingContext extends ServiceContext {
  vehicle: { id: string; vin: string; make: string; model: string };
  customer: { id: string; fullName: string; dealershipId: string };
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

export interface IAppointmentRepository {
  loadServiceContext(input: {
    dealershipId: string;
    serviceTypeCode: string;
  }): Promise<ServiceContext>;

  loadContext(input: {
    dealershipId: string;
    vin: string;
    serviceTypeCode: string;
  }): Promise<BookingContext>;

  loadAppointment(
    dealershipId: string,
    appointmentId: string,
  ): Promise<{ record: AppointmentRecord; context: ServiceContext } | undefined>;

  findCandidates(input: FindCandidatesInput): Promise<CandidatePools>;

  /**
   * The response a completed Idempotency-Key is holding, if it is holding one.
   * Separate from the claim inside `createAppointment` because a retry has to be
   * recognised before a technician and a bay are planned for it.
   */
  findCompletedBooking(
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<AppointmentView | undefined>;

  createAppointment(input: CreateAppointmentInput): Promise<CreateAppointmentOutcome>;

  reschedule(input: RescheduleAppointmentInput): Promise<RescheduleAppointmentOutcome>;

  cancel(input: {
    appointmentId: string;
    dealershipId: string;
    reason?: string;
  }): Promise<AppointmentView>;

  findView(dealershipId: string, appointmentId: string): Promise<AppointmentView | undefined>;

  listViews(
    dealershipId: string,
    filter: ListAppointmentsDto,
  ): Promise<{ appointments: AppointmentView[]; total: number }>;
}

export const IAppointmentRepository = Symbol('IAppointmentRepository');

export interface ResourceCalendarQuery {
  dealershipId: string;
  windowRange: string;
  requiredSkills: string[];
  requiredCapabilities: string[];
}

export interface ResourceCalendars {
  technicians: ResourceCalendar[];
  bays: ResourceCalendar[];
}

export interface IAvailabilityRepository {
  /**
   * Every shift, booking and blackout touching the window, in a fixed number of
   * queries whatever the window's size. The subtraction happens in memory.
   */
  loadCalendars(query: ResourceCalendarQuery): Promise<ResourceCalendars>;
}

export const IAvailabilityRepository = Symbol('IAvailabilityRepository');
