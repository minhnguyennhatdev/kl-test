import { describe, expect, it } from 'vitest';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot, containedInAny, overlapsAny } from '@modules/scheduling/domain/time-slot.js';

const at = (iso: string) => new Date(iso);
const slot = (startIso: string, endIso: string) => TimeSlot.of(at(startIso), at(endIso));

describe('TimeSlot', () => {
  describe('half-open bounds', () => {
    it('A4 · treats back-to-back slots as adjacent, not overlapping', () => {
      const morning = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');
      const next = slot('2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z');

      expect(morning.overlaps(next)).toBe(false);
      expect(next.overlaps(morning)).toBe(false);
      expect(morning.abuts(next)).toBe(true);
    });

    it('excludes the end instant', () => {
      const morning = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');

      expect(morning.containsInstant(at('2026-03-03T09:00:00Z'))).toBe(true);
      expect(morning.containsInstant(at('2026-03-03T09:59:59.999Z'))).toBe(true);
      expect(morning.containsInstant(at('2026-03-03T10:00:00Z'))).toBe(false);
      expect(morning.lastInstant).toEqual(at('2026-03-03T09:59:59.999Z'));
    });

    it('detects an overlap of a single millisecond', () => {
      const first = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');
      const second = slot('2026-03-03T09:59:59.999Z', '2026-03-03T11:00:00Z');

      expect(first.overlaps(second)).toBe(true);
    });
  });

  describe('duration', () => {
    it('B3 · a job whose tail runs into the next one overlaps, though its start is free', () => {
      const existing = slot('2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z');
      const requested = TimeSlot.fromDuration(at('2026-03-03T09:30:00Z'), 60);

      expect(existing.containsInstant(requested.start)).toBe(false);
      expect(requested.overlaps(existing)).toBe(true);
    });

    it('reports the duration it was built with', () => {
      expect(TimeSlot.fromDuration(at('2026-03-03T09:00:00Z'), 45).durationMinutes).toBe(45);
      expect(slot('2026-03-03T09:00:00Z', '2026-03-03T11:30:00Z').durationMinutes).toBe(150);
    });
  });

  describe('E5 · rejects slots that cannot exist', () => {
    it('refuses an inverted slot', () => {
      expect(() => slot('2026-03-03T10:00:00Z', '2026-03-03T09:00:00Z')).toThrow(DomainError);
    });

    it('refuses an empty slot', () => {
      expect(() => slot('2026-03-03T09:00:00Z', '2026-03-03T09:00:00Z')).toThrow(
        expect.objectContaining({ code: 'invalid-time-slot' }),
      );
    });

    it.each([0, -30, Number.NaN, Number.POSITIVE_INFINITY])(
      'refuses a duration of %s minutes',
      (minutes) => {
        expect(() => TimeSlot.fromDuration(at('2026-03-03T09:00:00Z'), minutes)).toThrow(
          DomainError,
        );
      },
    );

    it('refuses an invalid instant', () => {
      expect(() => TimeSlot.of(new Date('nonsense'), at('2026-03-03T10:00:00Z'))).toThrow(
        DomainError,
      );
    });
  });

  describe('B6 · turnaround buffer', () => {
    it('extends the blocking range so an adjacent booking now collides', () => {
      const service = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');
      const nextJob = slot('2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z');

      expect(service.overlaps(nextJob)).toBe(false);
      expect(service.extendEndBy(15).overlaps(nextJob)).toBe(true);
    });

    it('is a no-op for a zero buffer and keeps the original start', () => {
      const service = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');

      expect(service.extendEndBy(0).equals(service)).toBe(true);
      expect(service.extendEndBy(30).start).toEqual(service.start);
      expect(service.extendEndBy(30).contains(service)).toBe(true);
    });

    it('refuses a negative buffer', () => {
      expect(() => slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z').extendEndBy(-5)).toThrow(
        DomainError,
      );
    });
  });

  describe('immutability', () => {
    it('does not hand out references a caller can mutate', () => {
      const service = slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z');
      const borrowed = service.start;
      borrowed.setUTCFullYear(1999);

      expect(service.start).toEqual(at('2026-03-03T09:00:00Z'));
    });
  });

  describe('collection helpers', () => {
    const windows = [
      slot('2026-03-03T08:00:00Z', '2026-03-03T12:00:00Z'),
      slot('2026-03-03T13:00:00Z', '2026-03-03T18:00:00Z'),
    ];

    it('finds a window that fully contains the slot', () => {
      expect(containedInAny(slot('2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z'), windows)).toBe(
        true,
      );
    });

    it('refuses a slot that straddles the gap between two windows', () => {
      expect(containedInAny(slot('2026-03-03T11:30:00Z', '2026-03-03T13:30:00Z'), windows)).toBe(
        false,
      );
    });

    it('detects an overlap against a list', () => {
      expect(overlapsAny(slot('2026-03-03T12:15:00Z', '2026-03-03T12:45:00Z'), windows)).toBe(
        false,
      );
      expect(overlapsAny(slot('2026-03-03T11:00:00Z', '2026-03-03T11:30:00Z'), windows)).toBe(true);
    });
  });
});
