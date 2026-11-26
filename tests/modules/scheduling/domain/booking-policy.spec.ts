import { describe, expect, it } from 'vitest';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import {
  assertSingleCalendarDay,
  assertWithinBookingWindow,
  assertWithinShift,
  blockingSlotFor,
  serviceSlotFor,
  type BookingPolicy,
} from '@modules/scheduling/domain/booking-policy.js';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';
import { instantAt } from '@modules/scheduling/domain/zone.js';

const LONDON = 'Europe/London';

const policy: BookingPolicy = {
  minLeadMinutes: 120,
  horizonDays: 90,
  turnaroundBufferMinutes: 0,
};

const now = new Date('2026-03-03T08:00:00Z');
const slot = (startIso: string, endIso: string) =>
  TimeSlot.of(new Date(startIso), new Date(endIso));

describe('serviceSlotFor', () => {
  it('derives the window from the service type duration', () => {
    const service = serviceSlotFor(new Date('2026-03-03T09:00:00Z'), 90);

    expect(service.end).toEqual(new Date('2026-03-03T10:30:00Z'));
    expect(service.durationMinutes).toBe(90);
  });
});

describe('B6 · blockingSlotFor', () => {
  it('blocks the resources for the service plus the turnaround buffer', () => {
    const service = serviceSlotFor(new Date('2026-03-03T09:00:00Z'), 60);
    const blocking = blockingSlotFor(service, { ...policy, turnaroundBufferMinutes: 15 });

    expect(blocking.start).toEqual(service.start);
    expect(blocking.end).toEqual(new Date('2026-03-03T10:15:00Z'));
    expect(blocking.contains(service)).toBe(true);
  });

  it('is the service window itself when the dealership keeps no buffer', () => {
    const service = serviceSlotFor(new Date('2026-03-03T09:00:00Z'), 60);

    expect(blockingSlotFor(service, policy).equals(service)).toBe(true);
  });
});

describe('assertWithinBookingWindow', () => {
  it('accepts a booking comfortably ahead', () => {
    expect(() =>
      assertWithinBookingWindow(new Date('2026-03-04T09:00:00Z'), now, policy),
    ).not.toThrow();
  });

  it('C6 · refuses a start in the past', () => {
    expect(() => assertWithinBookingWindow(new Date('2026-03-03T07:59:00Z'), now, policy)).toThrow(
      expect.objectContaining({ code: 'start-in-the-past' }),
    );
  });

  it('C7 · refuses a start inside the lead time', () => {
    expect(() => assertWithinBookingWindow(new Date('2026-03-03T09:59:00Z'), now, policy)).toThrow(
      expect.objectContaining({ code: 'lead-time-violation' }),
    );
  });

  it('C7 · accepts a start exactly at the lead-time boundary', () => {
    expect(() =>
      assertWithinBookingWindow(new Date('2026-03-03T10:00:00Z'), now, policy),
    ).not.toThrow();
  });

  it('C7 · refuses a start beyond the booking horizon', () => {
    expect(() => assertWithinBookingWindow(new Date('2026-06-02T09:00:00Z'), now, policy)).toThrow(
      expect.objectContaining({ code: 'beyond-booking-horizon' }),
    );
  });

  it('reports the lead time it measured, so the error can be acted on', () => {
    try {
      assertWithinBookingWindow(new Date('2026-03-03T09:30:00Z'), now, policy);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).detail).toMatchObject({
        minLeadMinutes: 120,
        leadMinutes: 90,
      });
    }
  });
});

describe('C8 · assertSingleCalendarDay', () => {
  it('accepts a job that finishes on the day it started', () => {
    expect(() =>
      assertSingleCalendarDay(slot('2026-03-03T09:00:00Z', '2026-03-03T11:00:00Z'), LONDON),
    ).not.toThrow();
  });

  it('accepts a job ending exactly at local midnight', () => {
    expect(() =>
      assertSingleCalendarDay(slot('2026-03-03T22:00:00Z', '2026-03-04T00:00:00Z'), LONDON),
    ).not.toThrow();
  });

  it('refuses a job that runs over midnight', () => {
    expect(() =>
      assertSingleCalendarDay(slot('2026-03-03T23:00:00Z', '2026-03-04T01:00:00Z'), LONDON),
    ).toThrow(expect.objectContaining({ code: 'service-spans-multiple-days' }));
  });

  it('judges the day in dealership-local time, not UTC', () => {
    // 23:00-00:30 UTC is one Tokyo day (08:00-09:30) and two London days.
    const overnightInUtc = slot('2026-03-03T23:00:00Z', '2026-03-04T00:30:00Z');

    expect(() => assertSingleCalendarDay(overnightInUtc, 'Asia/Tokyo')).not.toThrow();
    expect(() => assertSingleCalendarDay(overnightInUtc, LONDON)).toThrow(DomainError);
  });

  it('accepts a job across the spring-forward boundary', () => {
    const acrossDst = TimeSlot.fromDuration(
      instantAt('2026-03-29', { hour: 0, minute: 30 }, LONDON),
      120,
    );

    expect(() => assertSingleCalendarDay(acrossDst, LONDON)).not.toThrow();
  });
});

describe('C4 · assertWithinShift', () => {
  const shifts = [
    slot('2026-03-03T08:00:00Z', '2026-03-03T12:00:00Z'),
    slot('2026-03-03T13:00:00Z', '2026-03-03T18:00:00Z'),
  ];

  it('accepts a job covered by one shift', () => {
    expect(() =>
      assertWithinShift(slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z'), shifts),
    ).not.toThrow();
  });

  it('refuses a job that runs past the end of the shift', () => {
    expect(() =>
      assertWithinShift(slot('2026-03-03T11:30:00Z', '2026-03-03T12:30:00Z'), shifts),
    ).toThrow(expect.objectContaining({ code: 'outside-technician-shift' }));
  });

  it('refuses a job that straddles a break, even though both halves are covered', () => {
    expect(() =>
      assertWithinShift(slot('2026-03-03T11:00:00Z', '2026-03-03T14:00:00Z'), shifts),
    ).toThrow(DomainError);
  });

  it('refuses a technician with no shift at all that day', () => {
    expect(() =>
      assertWithinShift(slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z'), []),
    ).toThrow(DomainError);
  });
});
