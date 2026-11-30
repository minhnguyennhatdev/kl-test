import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot, containedInAny } from '@commons/time/time-slot.js';
import { localDateOf } from '@commons/time/zone.js';

export interface BookingPolicy {
  /** How soon from now a booking may start. Protects the workshop's morning plan. */
  minLeadMinutes: number;
  /** How far ahead a booking may be made. */
  horizonDays: number;
  /** Turnaround between jobs on the same resource. Part of the blocking range. */
  turnaroundBufferMinutes: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** What the customer is told: the service window itself. */
export function serviceSlotFor(desiredStart: Date, durationMinutes: number): TimeSlot {
  return TimeSlot.fromDuration(desiredStart, durationMinutes);
}

/**
 * What the resources are actually blocked for: the service plus the dealership's
 * turnaround buffer. The exclusion constraints operate on this range, so a buffer
 * is enforced by the same mechanism as an overlap rather than a second code path.
 */
export function blockingSlotFor(serviceSlot: TimeSlot, policy: BookingPolicy): TimeSlot {
  return serviceSlot.extendEndBy(policy.turnaroundBufferMinutes);
}

export function assertWithinBookingWindow(
  desiredStart: Date,
  now: Date,
  policy: BookingPolicy,
): void {
  const startMs = desiredStart.getTime();
  const nowMs = now.getTime();

  if (startMs < nowMs) {
    throw new DomainError('start-in-the-past', 'An appointment cannot start in the past', {
      desiredStart: desiredStart.toISOString(),
      now: now.toISOString(),
    });
  }

  if (startMs - nowMs < policy.minLeadMinutes * MINUTE_MS) {
    throw new DomainError(
      'lead-time-violation',
      `An appointment must be booked at least ${policy.minLeadMinutes} minutes ahead`,
      {
        desiredStart: desiredStart.toISOString(),
        minLeadMinutes: policy.minLeadMinutes,
        leadMinutes: Math.floor((startMs - nowMs) / MINUTE_MS),
      },
    );
  }

  if (startMs - nowMs > policy.horizonDays * DAY_MS) {
    throw new DomainError(
      'beyond-booking-horizon',
      `An appointment cannot be booked more than ${policy.horizonDays} days ahead`,
      { desiredStart: desiredStart.toISOString(), horizonDays: policy.horizonDays },
    );
  }
}

/**
 * ASM-10: a job must finish on the day it started, in dealership-local time.
 * Multi-day work such as bodywork is out of scope, and saying so precisely beats
 * letting it surface as a vague "outside opening hours".
 */
export function assertSingleCalendarDay(slot: TimeSlot, timezone: string): void {
  const startDate = localDateOf(slot.start, timezone);
  const endDate = localDateOf(slot.lastInstant, timezone);
  if (startDate !== endDate) {
    throw new DomainError(
      'service-spans-multiple-days',
      'A service must finish on the day it starts',
      { startDate, endDate, timezone },
    );
  }
}

export function assertWithinShift(slot: TimeSlot, shifts: readonly TimeSlot[]): void {
  if (!containedInAny(slot, shifts)) {
    throw new DomainError(
      'outside-technician-shift',
      `No single shift covers the whole of ${slot.toString()}`,
      { start: slot.start.toISOString(), end: slot.end.toISOString() },
    );
  }
}
