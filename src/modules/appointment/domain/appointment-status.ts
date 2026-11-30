import { DomainError } from '@commons/exceptions/domain.exception.js';

export const APPOINTMENT_STATUSES = [
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/**
 * CONFIRMED ─┬─> IN_PROGRESS ─┬─> COMPLETED
 *            │                └─> CANCELLED
 *            ├─> CANCELLED
 *            └─> NO_SHOW ──────> IN_PROGRESS
 *
 * NO_SHOW is not terminal. The workshop kept the slot (see migration 0004: only
 * CANCELLED releases it), so a customer who turns up late can still be worked on
 * without rebooking. COMPLETED and CANCELLED are terminal.
 */
const TRANSITIONS: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = {
  CONFIRMED: ['IN_PROGRESS', 'CANCELLED', 'NO_SHOW'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  NO_SHOW: ['IN_PROGRESS'],
  COMPLETED: [],
  CANCELLED: [],
};

/** Statuses that keep hold of their resources. Mirrors the exclusion-constraint predicate. */
export function holdsResources(status: AppointmentStatus): boolean {
  return status !== 'CANCELLED';
}

export function canTransition(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: AppointmentStatus, to: AppointmentStatus): void {
  if (!canTransition(from, to)) {
    throw new DomainError(
      'illegal-status-transition',
      `An appointment cannot move from ${from} to ${to}`,
      { from, to, allowed: TRANSITIONS[from] },
    );
  }
}
