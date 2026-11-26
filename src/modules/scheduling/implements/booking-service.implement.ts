import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { IClock } from '@commons/modules/clock/clock.interface.js';
import { config } from '@configs/configuration.js';
import { halfOpenRange } from '@databases/postgres/range.js';
import {
  candidatePairs,
  orderCandidates,
} from '@modules/scheduling/domain/assignment-strategy.js';
import {
  type BookingPolicy,
  assertSingleCalendarDay,
  assertWithinBookingWindow,
  blockingSlotFor,
  serviceSlotFor,
} from '@modules/scheduling/domain/booking-policy.js';
import { assertWithinOpeningHours } from '@modules/scheduling/domain/opening-hours.js';
import { instantAt, localDateOf } from '@modules/scheduling/domain/zone.js';
import type { AppointmentView } from '@modules/scheduling/dtos/appointment.dto.js';
import {
  type BookAppointmentCommand,
  type BookingResult,
  IAppointmentRepository,
  type IBookingService,
} from '@modules/scheduling/scheduling.interface.js';

@Injectable()
export class BookingServiceImplement implements IBookingService {
  private readonly logger = new Logger(BookingServiceImplement.name);

  constructor(
    @Inject(IAppointmentRepository) private readonly repository: IAppointmentRepository,
    @Inject(IClock) private readonly clock: IClock,
  ) {}

  /**
   * Availability is advisory and booking is authoritative (ADR 0003). Everything
   * this method computes is an optimisation: it narrows the field to resources
   * that look free and ranks them. Whether the booking is legal is settled by the
   * exclusion constraints when the row goes in, not here.
   */
  async book(command: BookAppointmentCommand): Promise<BookingResult> {
    this.assertDealershipScope(command);

    const context = await this.repository.loadContext({
      dealershipId: command.dealershipId,
      vin: command.vin,
      serviceTypeCode: command.serviceTypeCode,
    });

    const timezone = context.dealership.timezone;
    const policy: BookingPolicy = {
      minLeadMinutes: config.BOOKING.MIN_LEAD_MINUTES,
      horizonDays: config.BOOKING.HORIZON_DAYS,
      turnaroundBufferMinutes: context.dealership.turnaroundBufferMinutes,
    };

    assertWithinBookingWindow(command.desiredStart, this.clock.now(), policy);

    const serviceSlot = serviceSlotFor(command.desiredStart, context.serviceType.durationMinutes);
    const blockingSlot = blockingSlotFor(serviceSlot, policy);

    assertSingleCalendarDay(serviceSlot, timezone);
    // Opening hours govern the service the customer is told about. The turnaround
    // buffer is workshop time, and it is the technician's shift that has to cover
    // it — which the candidate query checks against the blocking range.
    assertWithinOpeningHours(serviceSlot, context.schedule);

    const candidates = await this.repository.findCandidates({
      dealershipId: command.dealershipId,
      blockingRange: halfOpenRange(blockingSlot.start, blockingSlot.end),
      dayRange: this.localDayRange(serviceSlot.start, timezone),
      requiredSkills: context.serviceType.requiredSkills,
      requiredCapabilities: context.serviceType.requiredCapabilities,
    });

    this.assertSomethingCouldWork(candidates, context.serviceType);

    const technicians = orderCandidates(
      candidates.technicians.available,
      'LEAST_LOADED',
      command.preferredTechnicianId,
    );
    const bays = orderCandidates(candidates.bays.available, 'LEAST_LOADED');

    const outcome = await this.repository.createAppointment({
      idempotencyKey: command.idempotencyKey,
      requestFingerprint: fingerprintOf(command),
      pairs: candidatePairs(technicians, bays),
      dealershipId: command.dealershipId,
      customerId: context.customer.id,
      vehicleId: context.vehicle.id,
      serviceTypeId: context.serviceType.id,
      serviceStartsAt: serviceSlot.start,
      serviceEndsAt: serviceSlot.end,
      blockingRange: halfOpenRange(blockingSlot.start, blockingSlot.end),
      notes: command.notes,
    });

    switch (outcome.kind) {
      case 'created':
        this.logger.log(
          `Booked ${outcome.appointment.id} for ${context.serviceType.code} at ${serviceSlot.start.toISOString()}`,
        );
        return { appointment: outcome.appointment, replayed: false };

      case 'replayed':
        return { appointment: outcome.body, replayed: true };

      case 'exhausted':
        // Every candidate pair lost a race between the read and the write. The
        // database, not this service, decided that.
        throw new DomainError(
          DOMAIN_ERROR.SLOT_UNAVAILABLE,
          'That slot was taken while the booking was being made',
          { desiredStart: command.desiredStart.toISOString() },
        );
    }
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

  private assertDealershipScope(command: BookAppointmentCommand): void {
    if (command.principalDealershipId && command.principalDealershipId !== command.dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'You cannot book into another dealership',
        { requested: command.dealershipId },
      );
    }
  }

  /**
   * B1, B2 and B7 are three different answers and deserve three different status
   * codes. "Nobody here is trained for this" is permanent; "everyone trained is
   * busy" is worth retrying at another time.
   */
  private assertSomethingCouldWork(
    candidates: Awaited<ReturnType<IAppointmentRepository['findCandidates']>>,
    serviceType: { code: string; requiredSkills: string[]; requiredCapabilities: string[] },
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
    command.vin,
    command.serviceTypeCode,
    command.desiredStart.toISOString(),
    command.preferredTechnicianId ?? null,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
