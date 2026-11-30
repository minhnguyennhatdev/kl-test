import { describe, expect, it } from 'vitest';
import {
  candidatePairs,
  orderCandidates,
} from '@modules/appointment/domain/assignment-strategy.js';

const candidate = (id: string, loadCount: number) => ({ id, loadCount });

describe('orderCandidates', () => {
  it('puts the least loaded resource first', () => {
    const ordered = orderCandidates([
      candidate('busy', 4),
      candidate('free', 0),
      candidate('middling', 2),
    ]);

    expect(ordered.map((c) => c.id)).toEqual(['free', 'middling', 'busy']);
  });

  it('breaks ties deterministically, so a retry picks the same resource', () => {
    const first = orderCandidates([candidate('b', 1), candidate('a', 1)]);
    const second = orderCandidates([candidate('a', 1), candidate('b', 1)]);

    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
  });

  it('ASM-1 · moves a preferred technician to the front', () => {
    const ordered = orderCandidates(
      [candidate('free', 0), candidate('preferred', 3)],
      'LEAST_LOADED',
      'preferred',
    );

    expect(ordered[0].id).toBe('preferred');
  });

  it('ignores a preference for someone who is not a candidate', () => {
    const ordered = orderCandidates(
      [candidate('free', 0), candidate('busy', 2)],
      'LEAST_LOADED',
      'not-in-the-list',
    );

    expect(ordered.map((c) => c.id)).toEqual(['free', 'busy']);
  });

  it('leaves the order alone under FIRST_FIT', () => {
    const ordered = orderCandidates([candidate('b', 9), candidate('a', 0)], 'FIRST_FIT');

    expect(ordered.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('does not mutate the list it was given', () => {
    const input = [candidate('b', 2), candidate('a', 0)];
    orderCandidates(input);

    expect(input.map((c) => c.id)).toEqual(['b', 'a']);
  });
});

describe('candidatePairs', () => {
  it('pairs the best technician with the best bay first', () => {
    const pairs = candidatePairs(
      [candidate('t1', 0), candidate('t2', 1)],
      [candidate('b1', 0), candidate('b2', 1)],
    );

    expect(pairs[0]).toEqual({ technicianId: 't1', serviceBayId: 'b1' });
    expect(pairs).toHaveLength(4);
  });

  it('caps the attempts, because a run of conflicts means real contention', () => {
    const many = Array.from({ length: 10 }, (_, i) => candidate(`t${i}`, 0));

    expect(candidatePairs(many, many, 8)).toHaveLength(8);
  });

  it('spends the cap on distinct resources rather than on one technician', () => {
    // Five technicians, four bays, cap of eight. Row-major order would reach
    // only the first two technicians and refuse bookings while three sat idle;
    // scripts/race.ts caught that in a real run.
    const technicians = Array.from({ length: 5 }, (_, i) => candidate(`t${i}`, 0));
    const bays = Array.from({ length: 4 }, (_, i) => candidate(`b${i}`, 0));

    const pairs = candidatePairs(technicians, bays, 8);

    expect(new Set(pairs.map((pair) => pair.technicianId)).size).toBe(5);
    expect(new Set(pairs.map((pair) => pair.serviceBayId)).size).toBe(4);
  });

  it('opens with a perfect matching: no resource used twice', () => {
    const technicians = Array.from({ length: 4 }, (_, i) => candidate(`t${i}`, 0));
    const bays = Array.from({ length: 4 }, (_, i) => candidate(`b${i}`, 0));

    const opening = candidatePairs(technicians, bays, 8).slice(0, 4);

    expect(new Set(opening.map((pair) => pair.technicianId)).size).toBe(4);
    expect(new Set(opening.map((pair) => pair.serviceBayId)).size).toBe(4);
  });

  it('never repeats a pair', () => {
    const technicians = Array.from({ length: 3 }, (_, i) => candidate(`t${i}`, 0));
    const bays = Array.from({ length: 3 }, (_, i) => candidate(`b${i}`, 0));

    const pairs = candidatePairs(technicians, bays, 9);
    const unique = new Set(pairs.map((pair) => `${pair.technicianId}/${pair.serviceBayId}`));

    expect(unique.size).toBe(pairs.length);
    expect(pairs).toHaveLength(9);
  });

  it('returns nothing when either side is empty', () => {
    expect(candidatePairs([], [candidate('b1', 0)])).toEqual([]);
    expect(candidatePairs([candidate('t1', 0)], [])).toEqual([]);
  });
});
