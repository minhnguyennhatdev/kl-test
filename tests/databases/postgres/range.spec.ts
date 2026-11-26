import { describe, expect, it } from 'vitest';
import { halfOpenRange } from '@databases/postgres/range.js';

describe('halfOpenRange', () => {
  it('emits an inclusive lower and exclusive upper bound', () => {
    const literal = halfOpenRange(
      new Date('2026-03-03T09:00:00Z'),
      new Date('2026-03-03T10:00:00Z'),
    );

    expect(literal).toBe('["2026-03-03T09:00:00.000Z","2026-03-03T10:00:00.000Z")');
    expect(literal.startsWith('[')).toBe(true);
    expect(literal.endsWith(')')).toBe(true);
  });

  it('refuses an empty range', () => {
    const instant = new Date('2026-03-03T09:00:00Z');
    expect(() => halfOpenRange(instant, instant)).toThrow(RangeError);
  });

  it('refuses an inverted range', () => {
    expect(() =>
      halfOpenRange(new Date('2026-03-03T10:00:00Z'), new Date('2026-03-03T09:00:00Z')),
    ).toThrow(RangeError);
  });
});
