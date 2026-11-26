import { describe, expect, it } from 'vitest';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import {
  assertWithinOpeningHours,
  fitsWithinOpeningHours,
  openingWindowsFor,
  type OpeningSchedule,
} from '@modules/scheduling/domain/opening-hours.js';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';

// March 2026 is GMT in London, so local times read as UTC. 2026-03-02 is a Monday.
const schedule: OpeningSchedule = {
  timezone: 'Europe/London',
  weekly: [
    // Monday shuts over lunch: two windows, and a job may not straddle the gap.
    { weekday: 1, opens: '13:00', closes: '18:00' },
    { weekday: 1, opens: '08:00', closes: '12:00' },
    { weekday: 2, opens: '08:00', closes: '18:00' },
    { weekday: 3, opens: '08:00', closes: '18:00' },
    { weekday: 4, opens: '08:00', closes: '18:00' },
    { weekday: 5, opens: '08:00', closes: '18:00' },
    { weekday: 6, opens: '08:30', closes: '13:00' },
    // No Sunday row: a weekday with no hours is closed.
  ],
  exceptions: [
    { date: '2026-12-25', isClosed: true },
    { date: '2026-03-04', isClosed: false, opens: '10:00', closes: '14:00' },
  ],
};

const slot = (startIso: string, endIso: string) =>
  TimeSlot.of(new Date(startIso), new Date(endIso));

describe('openingWindowsFor', () => {
  it('returns the windows in chronological order whatever order the rows arrive in', () => {
    const windows = openingWindowsFor(schedule, '2026-03-02');

    expect(windows).toHaveLength(2);
    expect(windows[0].start).toEqual(new Date('2026-03-02T08:00:00Z'));
    expect(windows[1].start).toEqual(new Date('2026-03-02T13:00:00Z'));
  });

  it('C3 · returns nothing for a weekday with no hours', () => {
    expect(openingWindowsFor(schedule, '2026-03-08')).toEqual([]);
  });

  it('C3 · returns nothing for a dated closure', () => {
    expect(openingWindowsFor(schedule, '2026-12-25')).toEqual([]);
  });

  it('lets a dated exception override the weekly pattern', () => {
    const windows = openingWindowsFor(schedule, '2026-03-04');

    expect(windows).toHaveLength(1);
    expect(windows[0].start).toEqual(new Date('2026-03-04T10:00:00Z'));
    expect(windows[0].end).toEqual(new Date('2026-03-04T14:00:00Z'));
  });

  it('refuses an exception that is open but carries no hours', () => {
    const broken: OpeningSchedule = {
      ...schedule,
      exceptions: [{ date: '2026-03-05', isClosed: false }],
    };

    expect(() => openingWindowsFor(broken, '2026-03-05')).toThrow(DomainError);
  });
});

describe('fitsWithinOpeningHours', () => {
  it('accepts a job inside the working day', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z'), schedule),
    ).toBe(true);
  });

  it('accepts a job that ends exactly at closing time', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-03T17:00:00Z', '2026-03-03T18:00:00Z'), schedule),
    ).toBe(true);
  });

  it('C1 · refuses a job that starts before opening', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-03T07:00:00Z', '2026-03-03T08:30:00Z'), schedule),
    ).toBe(false);
  });

  it('C2 · refuses a job that starts open but finishes after closing', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-03T17:30:00Z', '2026-03-03T18:30:00Z'), schedule),
    ).toBe(false);
  });

  it('refuses a job that straddles the lunch break', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-02T11:30:00Z', '2026-03-02T13:30:00Z'), schedule),
    ).toBe(false);
    expect(
      fitsWithinOpeningHours(slot('2026-03-02T11:00:00Z', '2026-03-02T12:00:00Z'), schedule),
    ).toBe(true);
    expect(
      fitsWithinOpeningHours(slot('2026-03-02T13:00:00Z', '2026-03-02T14:00:00Z'), schedule),
    ).toBe(true);
  });

  it('C3 · refuses a job on a closed day', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-08T09:00:00Z', '2026-03-08T10:00:00Z'), schedule),
    ).toBe(false);
    expect(
      fitsWithinOpeningHours(slot('2026-12-25T09:00:00Z', '2026-12-25T10:00:00Z'), schedule),
    ).toBe(false);
  });

  it('respects the narrowed hours of a dated exception', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-04T09:00:00Z', '2026-03-04T10:00:00Z'), schedule),
    ).toBe(false);
    expect(
      fitsWithinOpeningHours(slot('2026-03-04T10:00:00Z', '2026-03-04T11:00:00Z'), schedule),
    ).toBe(true);
  });

  it('refuses a job that runs past midnight into the next open day', () => {
    expect(
      fitsWithinOpeningHours(slot('2026-03-03T23:00:00Z', '2026-03-04T01:00:00Z'), schedule),
    ).toBe(false);
  });

  it('reads opening hours as local wall-clock time, not UTC', () => {
    // July is BST: 08:00 local is 07:00 UTC, so a job at 07:30 UTC is open and
    // one at 06:30 UTC is not.
    expect(
      fitsWithinOpeningHours(slot('2026-07-02T07:30:00Z', '2026-07-02T08:30:00Z'), schedule),
    ).toBe(true);
    expect(
      fitsWithinOpeningHours(slot('2026-07-02T06:30:00Z', '2026-07-02T07:30:00Z'), schedule),
    ).toBe(false);
  });
});

describe('assertWithinOpeningHours', () => {
  it('names the reason so the API can map it without parsing prose', () => {
    expect(() =>
      assertWithinOpeningHours(slot('2026-03-03T17:30:00Z', '2026-03-03T18:30:00Z'), schedule),
    ).toThrow(expect.objectContaining({ code: 'outside-opening-hours' }));
  });

  it('passes a job that fits', () => {
    expect(() =>
      assertWithinOpeningHours(slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z'), schedule),
    ).not.toThrow();
  });
});
