import { describe, expect, it } from 'vitest';
import {
  type ResourceCalendar,
  computeAvailability,
  nearestSlots,
} from '@modules/scheduling/domain/availability.js';
import type { OpeningSchedule } from '@modules/scheduling/domain/opening-hours.js';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';

/**
 * Europe/London, the first week of March 2026: local time is still GMT, so every
 * instant below reads as its own wall clock. DST is exercised separately.
 */
const TIMEZONE = 'Europe/London';
const TUESDAY = '2026-03-03';
const WEDNESDAY = '2026-03-04';
const SUNDAY = '2026-03-08';

const schedule: OpeningSchedule = {
  timezone: TIMEZONE,
  weekly: [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    opens: '08:00',
    closes: '18:00',
  })),
  exceptions: [],
};

const on = (date: string, time: string) => new Date(`${date}T${time}:00Z`);
const at = (time: string) => on(TUESDAY, time);
const span = (from: string, to: string) => TimeSlot.of(at(from), at(to));

const workingDay = (date = TUESDAY) => TimeSlot.of(on(date, '00:00'), on(date, '23:59'));

const technician = (id: string, busy: TimeSlot[] = [], shifts = [span('08:00', '18:00')]) =>
  ({ id, shifts, busy }) satisfies ResourceCalendar;

const bay = (id: string, busy: TimeSlot[] = []) => ({ id, busy }) satisfies ResourceCalendar;

const query = (overrides: Partial<Parameters<typeof computeAvailability>[0]> = {}) =>
  computeAvailability({
    window: workingDay(),
    schedule,
    durationMinutes: 60,
    turnaroundBufferMinutes: 0,
    granularityMinutes: 30,
    earliestStart: new Date('2026-03-01T00:00:00Z'),
    technicians: [technician('tech-1')],
    bays: [bay('bay-1')],
    ...overrides,
  });

const startsOf = (slots: ReturnType<typeof computeAvailability>) =>
  slots.map((slot) => slot.start.toISOString());

/** The grid lists full slots too; these are the ones a booking could take. */
const bookableStarts = (slots: ReturnType<typeof computeAvailability>) =>
  startsOf(slots.filter((slot) => slot.capacity > 0));

describe('computeAvailability', () => {
  it('anchors starts to the opening time, not to the caller’s clock', () => {
    const slots = query({
      window: TimeSlot.of(at('08:07'), on(WEDNESDAY, '00:00')),
    });

    // 08:07 was asked for; 08:30 is the first offer, because 08:00 is behind us
    // and the grid belongs to the workshop, not to the request.
    expect(startsOf(slots)[0]).toBe(at('08:30').toISOString());
  });

  it('offers every grid start from opening until the job would run past closing', () => {
    const starts = startsOf(query());

    expect(starts[0]).toBe(at('08:00').toISOString());
    expect(starts.at(-1)).toBe(at('17:00').toISOString());
    expect(starts).toHaveLength(19);
    expect(starts).not.toContain(at('17:30').toISOString());
  });

  it('keeps the starts a busy technician covers, at capacity zero', () => {
    const slots = query({ technicians: [technician('tech-1', [span('09:00', '10:00')])] });
    const bookable = bookableStarts(slots);

    expect(bookable).toContain(at('08:00').toISOString());
    expect(bookable).not.toContain(at('08:30').toISOString());
    expect(bookable).not.toContain(at('09:00').toISOString());
    expect(bookable).not.toContain(at('09:30').toISOString());
    expect(bookable).toContain(at('10:00').toISOString());

    // Still on the grid, and still answerable: taken, not outside opening hours.
    expect(startsOf(slots)).toContain(at('09:00').toISOString());
    expect(slots.find((slot) => slot.start.toISOString() === at('09:00').toISOString())).toMatchObject(
      { capacity: 0 },
    );
  });

  it('reports how many resources are free, not merely that one is', () => {
    const slots = query({
      technicians: [technician('tech-1', [span('09:00', '10:00')]), technician('tech-2')],
      bays: [bay('bay-1'), bay('bay-2'), bay('bay-3')],
    });

    const nineThirty = slots.find((slot) => slot.start.toISOString() === at('09:30').toISOString());

    expect(nineThirty).toMatchObject({
      technicianCount: 1,
      bayCount: 3,
      capacity: 1,
    });
  });

  it('offers nothing when no bay is free, however many technicians are', () => {
    const slots = query({
      technicians: [technician('tech-1'), technician('tech-2')],
      bays: [bay('bay-1', [span('08:00', '18:00')])],
    });

    expect(bookableStarts(slots)).toEqual([]);
    expect(slots).toHaveLength(19);
    expect(slots.every((slot) => slot.capacity === 0 && slot.technicianCount === 2)).toBe(true);
  });

  it('C4 · will not offer a job that outlasts the technician’s shift', () => {
    const slots = query({
      technicians: [technician('tech-1', [], [span('08:00', '12:00')])],
    });

    expect(bookableStarts(slots).at(-1)).toBe(at('11:00').toISOString());
  });

  it('B6 · counts the turnaround buffer against the next job', () => {
    const withoutBuffer = bookableStarts(query({ bays: [bay('bay-1', [span('10:30', '11:00')])] }));
    const withBuffer = bookableStarts(
      query({
        turnaroundBufferMinutes: 15,
        bays: [bay('bay-1', [span('10:30', '11:00')])],
      }),
    );

    // 09:30-10:30 abuts the blocked window, so it is legal without a buffer and
    // illegal with one: the bay is held until 10:45.
    expect(withoutBuffer).toContain(at('09:30').toISOString());
    expect(withBuffer).not.toContain(at('09:30').toISOString());
  });

  it('C3 · offers nothing on a closed day', () => {
    const slots = query({ window: workingDay(SUNDAY) });

    expect(slots).toEqual([]);
  });

  it('covers every open day the window touches', () => {
    const slots = query({
      window: TimeSlot.of(on(TUESDAY, '00:00'), on('2026-03-05', '00:00')),
      technicians: [
        technician(
          'tech-1',
          [],
          [
            TimeSlot.of(on(TUESDAY, '08:00'), on(TUESDAY, '18:00')),
            TimeSlot.of(on(WEDNESDAY, '08:00'), on(WEDNESDAY, '18:00')),
          ],
        ),
      ],
    });

    const days = new Set(startsOf(slots).map((iso) => iso.slice(0, 10)));

    expect([...days].sort()).toEqual([TUESDAY, WEDNESDAY]);
  });

  it('never offers a start inside the booking lead time', () => {
    const starts = startsOf(query({ earliestStart: at('12:10') }));

    expect(starts[0]).toBe(at('12:30').toISOString());
  });

  it('stops at the limit rather than returning a fortnight of slots', () => {
    const slots = query({ limit: 4 });

    expect(slots).toHaveLength(4);
  });

  it('rejects a granularity that would never advance', () => {
    expect(() => query({ granularityMinutes: 0 })).toThrow(/positive number of minutes/);
  });
});

describe('nearestSlots', () => {
  const slots = query();

  it('never offers a full slot to someone who has just lost a race', () => {
    const withMidday = query({ technicians: [technician('tech-1', [span('12:00', '13:00')])] });
    const nearest = nearestSlots(withMidday, at('12:10'), 3);

    expect(startsOf(withMidday)).toContain(at('12:00').toISOString());
    expect(startsOf(nearest)).not.toContain(at('12:00').toISOString());
    expect(nearest.every((slot) => slot.capacity > 0)).toBe(true);
  });

  it('orders by distance from the desired time, either side of it', () => {
    const nearest = nearestSlots(slots, at('12:10'), 3);

    expect(startsOf(nearest)).toEqual([
      at('12:00').toISOString(),
      at('12:30').toISOString(),
      at('11:30').toISOString(),
    ]);
  });

  it('breaks a tie towards the earlier slot', () => {
    const nearest = nearestSlots(slots, at('12:15'), 1);

    expect(startsOf(nearest)).toEqual([at('12:00').toISOString()]);
  });

  it('returns nothing when none were asked for', () => {
    expect(nearestSlots(slots, at('12:00'), 0)).toEqual([]);
  });
});
