import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot, containedInAny } from '@commons/time/time-slot.js';
import { instantAt, isoWeekdayOf, localDateOf, parseLocalTime } from '@commons/time/zone.js';

export interface WeeklyOpeningHours {
  /** ISO-8601 weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
  opens: string;
  closes: string;
}

/** A dated override: a bank holiday, or one-off hours. */
export interface OpeningException {
  date: string;
  isClosed: boolean;
  opens?: string | null;
  closes?: string | null;
}

export interface OpeningSchedule {
  timezone: string;
  weekly: readonly WeeklyOpeningHours[];
  exceptions: readonly OpeningException[];
}

/**
 * The windows the dealership is open on one local date, as absolute instants.
 * A weekday may carry several rows — a workshop that shuts over lunch is two
 * windows, and a job may not straddle the gap.
 *
 * A weekday with no rows is closed. An exception always wins over the weekly
 * pattern.
 */
export function openingWindowsFor(schedule: OpeningSchedule, isoDate: string): TimeSlot[] {
  const exception = schedule.exceptions.find((candidate) => candidate.date === isoDate);

  if (exception) {
    if (exception.isClosed) return [];
    if (!exception.opens || !exception.closes) {
      throw new DomainError(
        'outside-opening-hours',
        `Opening exception on ${isoDate} is marked open but carries no hours`,
        { isoDate },
      );
    }
    return [windowOn(isoDate, exception.opens, exception.closes, schedule.timezone)];
  }

  const weekday = isoWeekdayOf(isoDate, schedule.timezone);
  return schedule.weekly
    .filter((row) => row.weekday === weekday)
    .map((row) => windowOn(isoDate, row.opens, row.closes, schedule.timezone))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

function windowOn(isoDate: string, opens: string, closes: string, timezone: string): TimeSlot {
  return TimeSlot.of(
    instantAt(isoDate, parseLocalTime(opens), timezone),
    instantAt(isoDate, parseLocalTime(closes), timezone),
  );
}

/**
 * The whole job must sit inside a single window. A service that starts before
 * closing but finishes after it does not fit, and neither does one that spans a
 * lunch break.
 */
export function fitsWithinOpeningHours(slot: TimeSlot, schedule: OpeningSchedule): boolean {
  const openingDate = localDateOf(slot.start, schedule.timezone);
  if (localDateOf(slot.lastInstant, schedule.timezone) !== openingDate) {
    return false;
  }
  return containedInAny(slot, openingWindowsFor(schedule, openingDate));
}

export function assertWithinOpeningHours(slot: TimeSlot, schedule: OpeningSchedule): void {
  if (!fitsWithinOpeningHours(slot, schedule)) {
    throw new DomainError(
      'outside-opening-hours',
      `The dealership is not open for the whole of ${slot.toString()}`,
      {
        start: slot.start.toISOString(),
        end: slot.end.toISOString(),
        timezone: schedule.timezone,
      },
    );
  }
}
