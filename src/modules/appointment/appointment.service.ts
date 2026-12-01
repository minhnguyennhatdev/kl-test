import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { type DomainErrorCode, DOMAIN_ERROR } from '@commons/constants/exception.js';
import { pageView } from '@commons/dtos/pagination.dto.js';
import { DomainError, isDomainError } from '@commons/exceptions/domain.exception.js';
import { ClockService } from '@commons/modules/clock/clock.service.js';
import { MetricsService } from '@commons/modules/metrics/metrics.service.js';
import { config } from '@configs/configuration.js';
import { halfOpenRange } from '@databases/postgres/range.js';
import { assertTransition } from '@modules/appointment/domain/appointment-status.js';
import {
  type CandidatePair,
  candidatePairs,
  orderCandidates,
} from '@modules/appointment/domain/assignment-strategy.js';
import {
  type BookingPolicy,
  assertSingleCalendarDay,
  assertWithinBookingWindow,
  blockingSlotFor,
  serviceSlotFor,
} from '@modules/appointment/domain/booking-policy.js';
import { assertWithinOpeningHours } from '@modules/availability/domain/opening-hours.js';
import type { TimeSlot } from '@commons/time/time-slot.js';
import { instantAt, localDateOf } from '@commons/time/zone.js';
import type {
  AppointmentList,
  AppointmentView,
} from '@modules/appointment/dtos/appointment.dto.js';
import type { ListAppointmentsDto } from '@modules/appointment/dtos/list-appointments.dto.js';
import { AppointmentRepository } from '@modules/appointment/appointment.repository.js';
import { AvailabilityService } from '@modules/availability/availability.service.js';
import type {
  BookAppointmentCommand,
  BookingContext,
  BookingResult,
  CancelAppointmentCommand,
  CandidatePools,
  RescheduleAppointmentCommand,
  RescheduleResult,
} from '@modules/appointment/appointment.types.js';
import type { ServiceContext } from '@modules/availability/availability.types.js';

/**
 * Failures worth answering with alternatives: the dealership could do this job,
 * just not then. A vehicle clash is deliberately absent — availability knows
 * about technicians and bays, not about where that car already is, so any slot
 * it suggested could fail for exactly the same reason.
 */
const WORTH_SUGGESTING: ReadonlySet<DomainErrorCode> = new Set([
  DOMAIN_ERROR.NO_QUALIFIED_TECHNICIAN,
  DOMAIN_ERROR.NO_BAY_AVAILABLE,
  DOMAIN_ERROR.SLOT_UNAVAILABLE,
]);

@Injectable()
export class AppointmentService {
  private readonly logger = new Logger(AppointmentService.name);

  constructor(
    private readonly repository: AppointmentRepository,
    private readonly clock: ClockService,
    private readonly availability: AvailabilityService,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Availability is advisory and booking is authoritative (ADR 0003). Everything
   * this method computes is an optimisation: it narrows the field to resources
   * that look free and ranks them. Whether the booking is legal is settled by the
   * exclusion constraints when the row goes in, not here.
   */
  async book(command: BookAppointmentCommand): Promise<BookingResult> {
    if (command.principalDealershipId && command.principalDealershipId !== command.dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'You cannot book into another dealership',
        { requested: command.dealershipId },
      );
    }

    const requestFingerprint = fingerprintOf(command);

    // The key is claimed inside the booking transaction, which is what makes two
    // simultaneous retries safe — but that claim is reached only once a pair has
    // been planned. A retry of the booking that took the last pair would be
    // refused by the planner first, and the planner cannot tell a retry from a
    // rival, so a finished booking is answered before any planning happens.
    const finished = await this.repository.findCompletedBooking(
      command.idempotencyKey,
      requestFingerprint,
    );
    if (finished) return { appointment: finished, replayed: true };

    const [service, owner] = await Promise.all([
      this.availability.serviceContext({
        dealershipId: command.dealershipId,
        serviceTypeCode: command.serviceTypeCode,
      }),
      this.repository.loadVehicleOwner({
        dealershipId: command.dealershipId,
        vehicleId: command.vehicleId,
      }),
    ]);

    // E1. An unknown vehicle and another dealership's vehicle get the same answer.
    if (!owner) {
      throw new DomainError(
        DOMAIN_ERROR.VEHICLE_NOT_FOUND,
        'No such vehicle is registered to a customer of this dealership',
        { vehicleId: command.vehicleId, dealershipId: command.dealershipId },
      );
    }
    const context: BookingContext = { ...service, ...owner };

    return this.recordingRefusals(context, command.desiredStart, async () => {
      // Losing every candidate pair means the list was stale, not that the
      // workshop is full — the slot may well have four technicians free and this
      // request simply queued behind the wrong one. Look again before refusing.
      for (let attempt = 1; ; attempt += 1) {
        const plan = await this.planSlot({
          context,
          desiredStart: command.desiredStart,
          preferredTechnicianId: command.preferredTechnicianId,
        });

        const outcome = await this.repository.createAppointment({
          idempotencyKey: command.idempotencyKey,
          requestFingerprint,
          pairs: plan.pairs,
          dealershipId: command.dealershipId,
          customerId: context.customer.id,
          vehicleId: context.vehicle.id,
          serviceTypeId: context.serviceType.id,
          serviceStartsAt: plan.serviceSlot.start,
          serviceEndsAt: plan.serviceSlot.end,
          blockingRange: halfOpenRange(plan.blockingSlot.start, plan.blockingSlot.end),
          notes: command.notes,
        });

        if (outcome.kind === 'created') {
          this.metrics.appointmentCreated(context.serviceType.code);
          this.logger.log(
            `Booked ${outcome.appointment.id} for ${context.serviceType.code} at ${plan.serviceSlot.start.toISOString()}`,
          );
          return { appointment: outcome.appointment, replayed: false };
        }

        if (outcome.kind === 'replayed') {
          return { appointment: outcome.body, replayed: true };
        }

        if (attempt >= config.BOOKING.PLAN_ATTEMPTS) {
          // The database, not this service, decided that.
          throw new DomainError(
            DOMAIN_ERROR.SLOT_UNAVAILABLE,
            'That slot was taken while the booking was being made',
            { desiredStart: command.desiredStart.toISOString(), attempts: attempt },
          );
        }
      }
    });
  }

  /**
   * D2. The appointment keeps its identity and is reassigned from scratch, in one
   * transaction. Its own slot is excluded from the candidate search, because the
   * database excludes it too: an appointment never conflicts with the time it is
   * vacating.
   */
  async reschedule(command: RescheduleAppointmentCommand): Promise<RescheduleResult> {
    const dealershipId = this.requireDealership(command.principalDealershipId);
    const loaded = await this.repository.loadAppointment(dealershipId, command.appointmentId);

    if (!loaded) {
      throw new DomainError(DOMAIN_ERROR.APPOINTMENT_NOT_FOUND, 'No such appointment', {
        appointmentId: command.appointmentId,
      });
    }

    const { record } = loaded;
    if (record.status !== 'CONFIRMED') {
      throw new DomainError(
        DOMAIN_ERROR.ILLEGAL_STATUS_TRANSITION,
        `A ${record.status} appointment cannot be moved`,
        { appointmentId: record.id, status: record.status },
      );
    }

    const context: ServiceContext = {
      ...(await this.availability.dealershipCalendar(dealershipId)),
      serviceType: loaded.serviceType,
    };

    return this.recordingRefusals(context, command.desiredStart, async () => {
      const plan = await this.planSlot({
        context,
        desiredStart: command.desiredStart,
        preferredTechnicianId: command.preferredTechnicianId,
        excludeAppointmentId: record.id,
      });

      const outcome = await this.repository.reschedule({
        appointmentId: record.id,
        dealershipId,
        vehicleId: record.vehicleId,
        pairs: plan.pairs,
        serviceStartsAt: plan.serviceSlot.start,
        serviceEndsAt: plan.serviceSlot.end,
        blockingRange: halfOpenRange(plan.blockingSlot.start, plan.blockingSlot.end),
        notes: command.notes,
        movedFrom: {
          serviceStartsAt: record.serviceStartsAt,
          serviceEndsAt: record.serviceEndsAt,
        },
      });

      if (outcome.kind === 'exhausted') {
        throw new DomainError(
          DOMAIN_ERROR.SLOT_UNAVAILABLE,
          'That slot was taken while the appointment was being moved',
          { desiredStart: command.desiredStart.toISOString() },
        );
      }

      return {
        appointment: outcome.appointment,
        movedFrom: {
          serviceStartsAt: record.serviceStartsAt.toISOString(),
          serviceEndsAt: record.serviceEndsAt.toISOString(),
        },
      };
    });
  }

  /**
   * D1. ASM-15: cancellation is free and immediate, and the slot is rebookable
   * the moment this commits — the exclusion constraints simply stop seeing a
   * CANCELLED row.
   */
  async cancel(command: CancelAppointmentCommand): Promise<AppointmentView> {
    const dealershipId = this.requireDealership(command.principalDealershipId);
    const loaded = await this.repository.loadAppointment(dealershipId, command.appointmentId);

    if (!loaded) {
      throw new DomainError(DOMAIN_ERROR.APPOINTMENT_NOT_FOUND, 'No such appointment', {
        appointmentId: command.appointmentId,
      });
    }

    // Cancelling asks for a state, not a transition, so a client retrying a
    // cancellation it already made gets the same answer rather than a 409.
    if (loaded.record.status === 'CANCELLED') {
      return this.findById(dealershipId, command.appointmentId);
    }

    assertTransition(loaded.record.status, 'CANCELLED');

    return this.repository.cancel({
      appointmentId: command.appointmentId,
      dealershipId,
      reason: command.reason,
    });
  }

  async findById(dealershipId: string, appointmentId: string): Promise<AppointmentView> {
    const appointment = await this.repository.findView(dealershipId, appointmentId);
    if (!appointment) {
      throw new DomainError(DOMAIN_ERROR.APPOINTMENT_NOT_FOUND, 'No such appointment', {
        appointmentId,
      });
    }
    return appointment;
  }

  async list(dealershipId: string, filter: ListAppointmentsDto): Promise<AppointmentList> {
    const { appointments, total } = await this.repository.listViews(dealershipId, filter);
    return { appointments, page: pageView(filter, total) };
  }

  /** Policy, calendar and candidate resolution — identical for a booking and a move. */
  private async planSlot(input: {
    context: ServiceContext;
    desiredStart: Date;
    preferredTechnicianId?: string;
    excludeAppointmentId?: string;
  }): Promise<{
    serviceSlot: TimeSlot;
    blockingSlot: TimeSlot;
    pairs: CandidatePair[];
  }> {
    const { context } = input;
    const timezone = context.dealership.timezone;
    const policy: BookingPolicy = {
      minLeadMinutes: config.BOOKING.MIN_LEAD_MINUTES,
      horizonDays: config.BOOKING.HORIZON_DAYS,
      turnaroundBufferMinutes: context.dealership.turnaroundBufferMinutes,
    };

    assertWithinBookingWindow(input.desiredStart, this.clock.now(), policy);

    const serviceSlot = serviceSlotFor(input.desiredStart, context.serviceType.durationMinutes);
    const blockingSlot = blockingSlotFor(serviceSlot, policy);

    assertSingleCalendarDay(serviceSlot, timezone);
    // Opening hours govern the service the customer is told about. The turnaround
    // buffer is workshop time, and it is the technician's shift that has to cover
    // it — which the candidate query checks against the blocking range.
    assertWithinOpeningHours(serviceSlot, context.schedule);

    const candidates = await this.repository.findCandidates({
      dealershipId: context.dealership.id,
      blockingRange: halfOpenRange(blockingSlot.start, blockingSlot.end),
      dayRange: this.localDayRange(serviceSlot.start, timezone),
      requiredSkills: context.serviceType.requiredSkills,
      requiredCapabilities: context.serviceType.requiredCapabilities,
      excludeAppointmentId: input.excludeAppointmentId,
    });

    this.assertSomethingCouldWork(candidates, context.serviceType);

    const technicians = orderCandidates(
      candidates.technicians.available,
      'LEAST_LOADED',
      input.preferredTechnicianId,
    );
    const bays = orderCandidates(candidates.bays.available, 'LEAST_LOADED');

    return {
      serviceSlot,
      blockingSlot,
      pairs: candidatePairs(technicians, bays, config.BOOKING.MAX_CANDIDATE_PAIRS),
    };
  }

  /**
   * ASM-3. A 409 that only says "no" makes the caller guess; one that carries the
   * nearest bookable starts lets a service advisor offer them while the customer
   * is still on the phone. The lookup only runs on the failure path, and if it
   * fails the original answer is returned untouched — a missing suggestion must
   * never replace the reason.
   */
  private async recordingRefusals<T>(
    context: ServiceContext,
    desiredStart: Date,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!isDomainError(error)) throw error;

      // Every refusal this wrapper sees is a calendar or capacity answer, which
      // is what the metric is for. A spike in one reason is a different page
      // from a spike in another.
      this.metrics.bookingConflict(error.code);

      if (!WORTH_SUGGESTING.has(error.code)) throw error;
      throw await this.withAlternatives(error, context, desiredStart);
    }
  }

  private async withAlternatives(
    error: DomainError,
    context: ServiceContext,
    desiredStart: Date,
  ): Promise<DomainError> {
    try {
      const alternatives = await this.availability.nearest({
        dealershipId: context.dealership.id,
        serviceTypeCode: context.serviceType.code,
        around: desiredStart,
        count: config.AVAILABILITY.ALTERNATIVES,
      });
      if (alternatives.length === 0) return error;
      return new DomainError(error.code, error.message, {
        ...error.detail,
        alternatives,
      });
    } catch (lookupFailure) {
      this.logger.warn(`Could not suggest alternatives: ${String(lookupFailure)}`);
      return error;
    }
  }

  private requireDealership(principalDealershipId?: string): string {
    const dealershipId = principalDealershipId?.trim();
    if (!dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'An x-dealership-id header is required',
      );
    }
    return dealershipId;
  }

  /**
   * B1, B2 and B7 are three different answers and deserve three different status
   * codes. "Nobody here is trained for this" is permanent; "everyone trained is
   * busy" is worth retrying at another time.
   */
  private assertSomethingCouldWork(
    candidates: CandidatePools,
    serviceType: {
      code: string;
      requiredSkills: string[];
      requiredCapabilities: string[];
    },
  ): void {
    if (candidates.technicians.pool === 0) {
      throw new DomainError(
        DOMAIN_ERROR.NO_SKILLED_TECHNICIAN,
        `No technician at this dealership holds the skills for ${serviceType.code}`,
        { requiredSkills: serviceType.requiredSkills },
      );
    }

    if (candidates.bays.pool === 0) {
      throw new DomainError(
        DOMAIN_ERROR.NO_CAPABLE_BAY,
        `No service bay at this dealership is equipped for ${serviceType.code}`,
        { requiredCapabilities: serviceType.requiredCapabilities },
      );
    }

    if (candidates.technicians.available.length === 0) {
      throw new DomainError(
        DOMAIN_ERROR.NO_QUALIFIED_TECHNICIAN,
        'Every qualified technician is busy or off shift for that slot',
        { qualifiedTechnicians: candidates.technicians.pool },
      );
    }

    if (candidates.bays.available.length === 0) {
      throw new DomainError(
        DOMAIN_ERROR.NO_BAY_AVAILABLE,
        'Every suitable service bay is occupied for that slot',
        { capableBays: candidates.bays.pool },
      );
    }
  }

  private localDayRange(instant: Date, timezone: string): string {
    const localDate = localDateOf(instant, timezone);
    return halfOpenRange(
      instantAt(localDate, { hour: 0, minute: 0 }, timezone),
      instantAt(localDate, { hour: 24, minute: 0 }, timezone),
    );
  }
}

/**
 * Binds an Idempotency-Key to the request it was first used for. Reusing a key
 * with a different payload is a client bug, and answering it with the original
 * booking would hide that.
 */
function fingerprintOf(command: BookAppointmentCommand): string {
  const canonical = JSON.stringify([
    command.dealershipId,
    command.vehicleId,
    command.serviceTypeCode,
    command.desiredStart.toISOString(),
    command.preferredTechnicianId ?? null,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
