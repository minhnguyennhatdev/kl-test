import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';

/**
 * The interval algebra is the foundation every booking rule stands on, and its
 * failure mode is a silent off-by-one rather than an exception. Example-based
 * tests pick the boundaries someone thought of; these assert the laws hold for
 * thousands of slots nobody chose.
 */

const instant = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) });
const minutes = fc.integer({ min: 1, max: 600 });

const anySlot = fc
  .tuple(instant, minutes)
  .map(([startMs, duration]) => TimeSlot.fromDuration(new Date(startMs), duration));

describe('TimeSlot algebra', () => {
  it('overlap is symmetric', () => {
    fc.assert(
      fc.property(anySlot, anySlot, (a, b) => {
        expect(a.overlaps(b)).toBe(b.overlaps(a));
      }),
    );
  });

  it('every slot overlaps itself', () => {
    fc.assert(
      fc.property(anySlot, (a) => {
        expect(a.overlaps(a)).toBe(true);
        expect(a.contains(a)).toBe(true);
      }),
    );
  });

  it('adjacent slots never overlap, however they are sized', () => {
    fc.assert(
      fc.property(instant, minutes, minutes, (startMs, first, second) => {
        const earlier = TimeSlot.fromDuration(new Date(startMs), first);
        const later = TimeSlot.fromDuration(earlier.end, second);

        expect(earlier.abuts(later)).toBe(true);
        expect(earlier.overlaps(later)).toBe(false);
      }),
    );
  });

  it('containment implies overlap', () => {
    fc.assert(
      fc.property(anySlot, anySlot, (a, b) => {
        if (a.contains(b)) {
          expect(a.overlaps(b)).toBe(true);
        }
      }),
    );
  });

  it('containment is transitive', () => {
    fc.assert(
      fc.property(anySlot, anySlot, anySlot, (a, b, c) => {
        if (a.contains(b) && b.contains(c)) {
          expect(a.contains(c)).toBe(true);
        }
      }),
    );
  });

  it('a slot built from a duration reports that duration back', () => {
    fc.assert(
      fc.property(instant, minutes, (startMs, duration) => {
        expect(TimeSlot.fromDuration(new Date(startMs), duration).durationMinutes).toBe(duration);
      }),
    );
  });

  it('extending the end never moves the start and always contains the original', () => {
    fc.assert(
      fc.property(anySlot, fc.integer({ min: 0, max: 120 }), (a, buffer) => {
        const extended = a.extendEndBy(buffer);

        expect(extended.start).toEqual(a.start);
        expect(extended.contains(a)).toBe(true);
        expect(extended.durationMinutes).toBe(a.durationMinutes + buffer);
      }),
    );
  });
});
