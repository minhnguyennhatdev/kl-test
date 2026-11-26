import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';
import {
  instantAt,
  isoWeekdayOf,
  localDatesBetween,
  localDateOf,
  parseLocalTime,
} from '@modules/scheduling/domain/zone.js';

const LONDON = 'Europe/London';
const localIso = (instant: Date, zone = LONDON) =>
  DateTime.fromJSDate(instant, { zone }).toFormat('yyyy-MM-dd HH:mm');

describe('parseLocalTime', () => {
  it('accepts HH:MM and the HH:MM:SS that Postgres time returns', () => {
    expect(parseLocalTime('08:00')).toEqual({ hour: 8, minute: 0 });
    expect(parseLocalTime('08:30:00')).toEqual({ hour: 8, minute: 30 });
    expect(parseLocalTime(' 18:00 ')).toEqual({ hour: 18, minute: 0 });
  });

  it('accepts 24:00 as midnight ending the day', () => {
    expect(parseLocalTime('24:00')).toEqual({ hour: 24, minute: 0 });
  });

  it.each(['25:00', '24:30', '08:60', 'noon', '', '8'])('rejects %s', (value) => {
    expect(() => parseLocalTime(value)).toThrow(DomainError);
  });
});

describe('localDateOf', () => {
  it('answers in the dealership zone, not UTC', () => {
    const lateEvening = new Date('2026-03-03T23:30:00Z');

    expect(localDateOf(lateEvening, LONDON)).toBe('2026-03-03');
    expect(localDateOf(lateEvening, 'Asia/Tokyo')).toBe('2026-03-04');
  });

  it('rejects an unknown zone', () => {
    expect(() => localDateOf(new Date(), 'Mars/Olympus_Mons')).toThrow(DomainError);
  });
});

describe('instantAt', () => {
  it('resolves a wall-clock time on a local date to an absolute instant', () => {
    expect(instantAt('2026-03-03', { hour: 8, minute: 0 }, LONDON)).toEqual(
      new Date('2026-03-03T08:00:00Z'),
    );
  });

  it('accounts for the zone offset in summer', () => {
    // British Summer Time: 08:00 local is 07:00 UTC.
    expect(instantAt('2026-07-03', { hour: 8, minute: 0 }, LONDON)).toEqual(
      new Date('2026-07-03T07:00:00Z'),
    );
  });

  it('treats 24:00 as midnight ending that day', () => {
    expect(instantAt('2026-03-03', { hour: 24, minute: 0 }, LONDON)).toEqual(
      new Date('2026-03-04T00:00:00Z'),
    );
  });
});

describe('isoWeekdayOf', () => {
  it('numbers Monday as 1 and Sunday as 7', () => {
    expect(isoWeekdayOf('2026-03-02', LONDON)).toBe(1);
    expect(isoWeekdayOf('2026-03-08', LONDON)).toBe(7);
  });
});

/**
 * C5. The workshop sells hours of a technician's time, so a service occupies a
 * fixed amount of *real* time. Across a daylight-saving boundary the wall clock
 * disagrees with the stopwatch, and the stopwatch is the one that pays.
 */
describe('C5 · daylight saving', () => {
  it('a two-hour job over the spring-forward boundary still takes two real hours', () => {
    const start = instantAt('2026-03-29', { hour: 0, minute: 30 }, LONDON);
    const slot = TimeSlot.fromDuration(start, 120);

    expect(localIso(slot.start)).toBe('2026-03-29 00:30');
    // Clocks jump 01:00 GMT -> 02:00 BST, so the wall clock shows three hours.
    expect(localIso(slot.end)).toBe('2026-03-29 03:30');
    expect(slot.durationMinutes).toBe(120);
    expect(slot.end.getTime() - slot.start.getTime()).toBe(120 * 60_000);
  });

  it('a two-hour job over the autumn-back boundary still takes two real hours', () => {
    const start = instantAt('2026-10-25', { hour: 0, minute: 30 }, LONDON);
    const slot = TimeSlot.fromDuration(start, 120);

    expect(localIso(slot.start)).toBe('2026-10-25 00:30');
    // Clocks fall 02:00 BST -> 01:00 GMT, so the wall clock shows one hour.
    expect(localIso(slot.end)).toBe('2026-10-25 01:30');
    expect(slot.durationMinutes).toBe(120);
  });

  it('keeps both ends of a transition day on the same local date', () => {
    const slot = TimeSlot.fromDuration(
      instantAt('2026-03-29', { hour: 0, minute: 30 }, LONDON),
      120,
    );

    expect(localDateOf(slot.start, LONDON)).toBe('2026-03-29');
    expect(localDateOf(slot.lastInstant, LONDON)).toBe('2026-03-29');
  });
});

describe('localDatesBetween', () => {
  it('lists every local date the window touches', () => {
    const dates = localDatesBetween(
      new Date('2026-03-03T22:00:00Z'),
      new Date('2026-03-05T09:00:00Z'),
      LONDON,
    );

    expect(dates).toEqual(['2026-03-03', '2026-03-04', '2026-03-05']);
  });

  it('does not drag in the next day when the window ends at local midnight', () => {
    const dates = localDatesBetween(
      new Date('2026-03-03T00:00:00Z'),
      new Date('2026-03-04T00:00:00Z'),
      LONDON,
    );

    expect(dates).toEqual(['2026-03-03']);
  });

  it('reads dates in the dealership zone, not in UTC', () => {
    // 23:30 UTC is already the 4th in Auckland.
    const dates = localDatesBetween(
      new Date('2026-03-03T23:30:00Z'),
      new Date('2026-03-03T23:59:00Z'),
      'Pacific/Auckland',
    );

    expect(dates).toEqual(['2026-03-04']);
  });

  it('is empty when the window has no width', () => {
    const instant = new Date('2026-03-03T09:00:00Z');

    expect(localDatesBetween(instant, instant, LONDON)).toEqual([]);
  });
});
