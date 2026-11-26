/**
 * Stable, machine-readable reasons. They are the `type` slugs of the RFC 9457
 * problem+json responses the API returns, so a client can branch on a failure
 * without parsing prose. Renaming one is a breaking API change.
 */
export type DomainErrorCode =
  | 'invalid-time-slot'
  | 'start-in-the-past'
  | 'lead-time-violation'
  | 'beyond-booking-horizon'
  | 'service-spans-multiple-days'
  | 'outside-opening-hours'
  | 'outside-technician-shift'
  | 'no-qualified-technician'
  | 'no-bay-available'
  | 'service-not-offered'
  | 'vehicle-already-booked'
  | 'slot-unavailable'
  | 'illegal-status-transition';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
