import { DomainError } from '@commons/exceptions/domain.exception.js';
import { type OpeningSchedule, openingWindowsFor } from './opening-hours.js';
import { TimeSlot, containedInAny, overlapsAny } from '@commons/time/time-slot.js';
import { localDatesBetween } from '@commons/time/zone.js';

const MINUTE_MS = 60_000;
const DEFAULT_SLOT_LIMIT = 500;

/**
 * One resource's calendar over the requested window, already fetched. Nothing in
 * here reads the database: the caller loads every busy range in a fixed number of
 * queries and this function subtracts them in memory, so the cost of answering
 * does not grow with the number of slots considered.
 */
export interface ResourceCalendar {
  id: string;
  /**
   * Windows the resource is on duty. Technicians have shifts and a job must fit
   * inside one of them; bays have none, and `undefined` means "no shift applies"
   * rather than "never available".
   */
  shifts?: readonly TimeSlot[];
  busy: readonly TimeSlot[];
}

export interface AvailabilityQuery {
  window: TimeSlot;
  schedule: OpeningSchedule;
  durationMinutes: number;
  turnaroundBufferMinutes: number;
  granularityMinutes: number;
  /** Nothing earlier is offered. The booking lead time, already applied. */
  earliestStart: Date;
  technicians: readonly ResourceCalendar[];
  bays: readonly ResourceCalendar[];
  limit?: number;
}

export interface AvailableSlot {
  start: Date;
  end: Date;
  technicianCount: number;
  bayCount: number;
  /** How many such appointments could be booked at once — the binding resource. */
  capacity: number;
}

/**
 * Advisory, by design (ADR 0003). This says what looked free a moment ago; only
 * the exclusion constraints on `appointment` decide whether a booking is legal.
 * Two advisors reading the same slot here will both be told it is free, and one
 * of them will lose at the write.
 *
 * Candidate starts are anchored to each opening window rather than to the
 * caller's `from`, so a 30-minute granularity offers 08:00, 08:30, 09:00 — the
 * times a service advisor would read out — regardless of when the request ran.
 */
export function computeAvailability(query: AvailabilityQuery): AvailableSlot[] {
  if (!Number.isFinite(query.granularityMinutes) || query.granularityMinutes <= 0) {
    throw new DomainError(
      'invalid-time-slot',
      `Availability granularity must be a positive number of minutes (got ${query.granularityMinutes})`,
      { granularityMinutes: query.granularityMinutes },
    );
  }

  // A job this dealership cannot do at all is not a full diary; it is a different
  // answer, and an empty grid is the honest one. "Never" is the write path's 422.
  if (query.technicians.length === 0 || query.bays.length === 0) return [];

  const step = query.granularityMinutes * MINUTE_MS;
  const earliest = Math.max(query.window.start.getTime(), query.earliestStart.getTime());
  const latest = query.window.end.getTime();
  const limit = query.limit ?? DEFAULT_SLOT_LIMIT;
  const slots: AvailableSlot[] = [];

  const dates = localDatesBetween(query.window.start, query.window.end, query.schedule.timezone);

  for (const date of dates) {
    for (const opening of openingWindowsFor(query.schedule, date)) {
      for (let startMs = opening.start.getTime(); startMs < latest; startMs += step) {
        if (slots.length >= limit) return slots;

        const service = TimeSlot.fromDuration(new Date(startMs), query.durationMinutes);
        // Past the tail of this opening window nothing later fits either.
        if (!opening.contains(service)) break;
        if (startMs < earliest) continue;

        // Resources are held for the service plus the turnaround buffer, which is
        // workshop time and may legitimately run past closing.
        const blocking = service.extendEndBy(query.turnaroundBufferMinutes);

        // A full slot is still part of the workshop's grid, and saying so is more
        // use to an advisor than omitting it: "ten o'clock is taken" and "we do
        // not work at ten" are different answers to the same question. Capacity
        // zero is the one that means unbookable.
        const technicianCount = countFree(query.technicians, blocking);
        const bayCount = countFree(query.bays, blocking);

        slots.push({
          start: service.start,
          end: service.end,
          technicianCount,
          bayCount,
          capacity: Math.min(technicianCount, bayCount),
        });
      }
    }
  }

  return slots;
}

/**
 * The `count` bookable starts closest to a desired time, nearest first. Offering
 * a full slot to someone who has just lost a race would be worse than offering
 * nothing, so the grid is narrowed here rather than by the caller.
 */
export function nearestSlots(
  slots: readonly AvailableSlot[],
  around: Date,
  count: number,
): AvailableSlot[] {
  const target = around.getTime();
  return slots
    .filter((slot) => slot.capacity > 0)
    .sort(
      (a, b) =>
        Math.abs(a.start.getTime() - target) - Math.abs(b.start.getTime() - target) ||
        a.start.getTime() - b.start.getTime(),
    )
    .slice(0, Math.max(0, count));
}

function countFree(resources: readonly ResourceCalendar[], blocking: TimeSlot): number {
  let free = 0;
  for (const resource of resources) {
    if (resource.shifts && !containedInAny(blocking, resource.shifts)) continue;
    if (overlapsAny(blocking, resource.busy)) continue;
    free += 1;
  }
  return free;
}
