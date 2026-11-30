import { describe, expect, it } from 'vitest';
import {
  APPOINTMENT_STATUSES,
  type AppointmentStatus,
  assertTransition,
  canTransition,
  holdsResources,
} from '@modules/appointment/domain/appointment-status.js';

describe('appointment status machine', () => {
  const legal: Array<[AppointmentStatus, AppointmentStatus]> = [
    ['CONFIRMED', 'IN_PROGRESS'],
    ['CONFIRMED', 'CANCELLED'],
    ['CONFIRMED', 'NO_SHOW'],
    ['IN_PROGRESS', 'COMPLETED'],
    ['IN_PROGRESS', 'CANCELLED'],
    ['NO_SHOW', 'IN_PROGRESS'],
  ];

  it.each(legal)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  const illegal: Array<[AppointmentStatus, AppointmentStatus]> = [
    ['CONFIRMED', 'COMPLETED'],
    ['IN_PROGRESS', 'NO_SHOW'],
    ['IN_PROGRESS', 'CONFIRMED'],
    ['NO_SHOW', 'COMPLETED'],
    ['NO_SHOW', 'CANCELLED'],
  ];

  it.each(illegal)('D5 · refuses %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => assertTransition(from, to)).toThrow(
      expect.objectContaining({ code: 'illegal-status-transition' }),
    );
  });

  it.each(['COMPLETED', 'CANCELLED'] as AppointmentStatus[])('treats %s as terminal', (status) => {
    for (const target of APPOINTMENT_STATUSES) {
      expect(canTransition(status, target)).toBe(false);
    }
  });

  it('lets a late customer be worked on after a no-show', () => {
    // The slot was never released, so there is nothing to rebook against.
    expect(canTransition('NO_SHOW', 'IN_PROGRESS')).toBe(true);
    expect(holdsResources('NO_SHOW')).toBe(true);
  });

  it('refuses to move a status to itself', () => {
    for (const status of APPOINTMENT_STATUSES) {
      expect(canTransition(status, status)).toBe(false);
    }
  });

  describe('holdsResources', () => {
    it('mirrors the exclusion-constraint predicate exactly', () => {
      // migrations/0004: WHERE (status <> 'CANCELLED')
      for (const status of APPOINTMENT_STATUSES) {
        expect(holdsResources(status)).toBe(status !== 'CANCELLED');
      }
    });
  });
});
