/**
 * Stable, machine-readable reasons. They are the `type` slugs of the RFC 9457
 * problem+json responses the API returns, so a client can branch on a failure
 * without parsing prose. Renaming one is a breaking API change.
 */
export const DOMAIN_ERROR = {
  INVALID_TIME_SLOT: 'invalid-time-slot',
  START_IN_THE_PAST: 'start-in-the-past',
  LEAD_TIME_VIOLATION: 'lead-time-violation',
  BEYOND_BOOKING_HORIZON: 'beyond-booking-horizon',
  SERVICE_SPANS_MULTIPLE_DAYS: 'service-spans-multiple-days',
  OUTSIDE_OPENING_HOURS: 'outside-opening-hours',
  OUTSIDE_TECHNICIAN_SHIFT: 'outside-technician-shift',
  NO_QUALIFIED_TECHNICIAN: 'no-qualified-technician',
  NO_BAY_AVAILABLE: 'no-bay-available',
  SERVICE_NOT_OFFERED: 'service-not-offered',
  VEHICLE_ALREADY_BOOKED: 'vehicle-already-booked',
  SLOT_UNAVAILABLE: 'slot-unavailable',
  ILLEGAL_STATUS_TRANSITION: 'illegal-status-transition',
} as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR)[keyof typeof DOMAIN_ERROR];
