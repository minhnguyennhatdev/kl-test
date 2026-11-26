import { DateTime } from 'luxon';
import { DomainError } from '@commons/exceptions/domain.exception.js';

/**
 * Instants are absolute and stored UTC. Opening hours and shifts are expressed in
 * the dealership's own wall-clock time, so every conversion between the two goes
 * through the dealership's IANA zone and nowhere else.
 */

const LOCAL_TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

export interface LocalTime {
  hour: number;
  minute: number;
}

/** Accepts both `HH:MM` and the `HH:MM:SS` that Postgres `time` returns. */
export function parseLocalTime(value: string): LocalTime {
  const match = LOCAL_TIME.exec(value.trim());
  if (!match) {
    throw new DomainError('invalid-time-slot', `Not a local time: ${value}`, {
      value,
    });
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) {
    throw new DomainError('invalid-time-slot', `Not a local time: ${value}`, {
      value,
    });
  }
  return { hour, minute };
}

/** The dealership-local calendar date an instant falls on, as `YYYY-MM-DD`. */
export function localDateOf(instant: Date, timezone: string): string {
  const date = DateTime.fromJSDate(instant, { zone: timezone });
  if (!date.isValid) {
    throw new DomainError('invalid-time-slot', `Unknown time zone: ${timezone}`, { timezone });
  }
  return date.toISODate() as string;
}

/**
 * Resolves a wall-clock time on a given local date to an absolute instant.
 * `24:00` means midnight ending that day, which is how a closing time of
 * midnight is expressed.
 */
export function instantAt(isoDate: string, time: LocalTime, timezone: string): Date {
  const day = DateTime.fromISO(isoDate, { zone: timezone });
  if (!day.isValid) {
    throw new DomainError('invalid-time-slot', `Not a valid local date: ${isoDate}`, {
      isoDate,
      timezone,
    });
  }
  const resolved =
    time.hour === 24
      ? day.plus({ days: 1 }).startOf('day')
      : day.set({
          hour: time.hour,
          minute: time.minute,
          second: 0,
          millisecond: 0,
        });
  return resolved.toJSDate();
}

export function isoWeekdayOf(isoDate: string, timezone: string): number {
  const day = DateTime.fromISO(isoDate, { zone: timezone });
  if (!day.isValid) {
    throw new DomainError('invalid-time-slot', `Not a valid local date: ${isoDate}`, { isoDate });
  }
  return day.weekday; // 1 = Monday … 7 = Sunday
}

/**
 * Every dealership-local calendar date the window touches, ascending. The upper
 * bound is exclusive, so a window ending exactly at local midnight does not drag
 * in the following day.
 */
export function localDatesBetween(start: Date, end: Date, timezone: string): string[] {
  if (end.getTime() <= start.getTime()) return [];

  const first = DateTime.fromJSDate(start, { zone: timezone }).startOf('day');
  if (!first.isValid) {
    throw new DomainError('invalid-time-slot', `Unknown time zone: ${timezone}`, { timezone });
  }
  const last = DateTime.fromJSDate(new Date(end.getTime() - 1), {
    zone: timezone,
  }).startOf('day');

  const dates: string[] = [];
  for (let cursor = first; cursor <= last; cursor = cursor.plus({ days: 1 })) {
    dates.push(cursor.toISODate() as string);
  }
  return dates;
}
