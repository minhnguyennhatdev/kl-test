/**
 * Stable, machine-readable reasons. They are the `type` slugs of the RFC 9457
 * problem+json responses the API returns, so a client can branch on a failure
 * without parsing prose. Renaming one is a breaking API change.
 */
export const DOMAIN_ERROR = {
  // shape of the request
  INVALID_TIME_SLOT: 'invalid-time-slot',
  AVAILABILITY_WINDOW_TOO_WIDE: 'availability-window-too-wide',

  // when
  START_IN_THE_PAST: 'start-in-the-past',
  LEAD_TIME_VIOLATION: 'lead-time-violation',
  BEYOND_BOOKING_HORIZON: 'beyond-booking-horizon',
  SERVICE_SPANS_MULTIPLE_DAYS: 'service-spans-multiple-days',
  OUTSIDE_OPENING_HOURS: 'outside-opening-hours',
  OUTSIDE_TECHNICIAN_SHIFT: 'outside-technician-shift',

  // what exists
  DEALERSHIP_NOT_FOUND: 'dealership-not-found',
  VEHICLE_NOT_FOUND: 'vehicle-not-found',
  APPOINTMENT_NOT_FOUND: 'appointment-not-found',
  SERVICE_NOT_OFFERED: 'service-not-offered',

  // the dealership can never do this job — a permanent answer, not "come back later"
  NO_SKILLED_TECHNICIAN: 'no-skilled-technician',
  NO_CAPABLE_BAY: 'no-capable-bay',

  // the dealership could, but not then — worth retrying at another time
  NO_QUALIFIED_TECHNICIAN: 'no-qualified-technician',
  NO_BAY_AVAILABLE: 'no-bay-available',
  VEHICLE_ALREADY_BOOKED: 'vehicle-already-booked',
  SLOT_UNAVAILABLE: 'slot-unavailable',

  // lifecycle and access
  ILLEGAL_STATUS_TRANSITION: 'illegal-status-transition',
  DEALERSHIP_SCOPE_VIOLATION: 'dealership-scope-violation',

  // idempotency
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  IDEMPOTENCY_KEY_REUSED: 'idempotency-key-reused',
  IDEMPOTENT_REQUEST_IN_FLIGHT: 'idempotent-request-in-flight',
} as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR)[keyof typeof DOMAIN_ERROR];

/**
 * 4xx only. Anything the domain throws is the caller's problem to understand;
 * a 5xx means this service broke, and the domain never claims that.
 *
 * The split that matters: 422 means "this request can never succeed as written",
 * 409 means "not right now, try another slot".
 */
export const DOMAIN_ERROR_STATUS: Readonly<Record<DomainErrorCode, number>> = {
  [DOMAIN_ERROR.INVALID_TIME_SLOT]: 422,
  [DOMAIN_ERROR.AVAILABILITY_WINDOW_TOO_WIDE]: 422,

  [DOMAIN_ERROR.START_IN_THE_PAST]: 422,
  [DOMAIN_ERROR.LEAD_TIME_VIOLATION]: 422,
  [DOMAIN_ERROR.BEYOND_BOOKING_HORIZON]: 422,
  [DOMAIN_ERROR.SERVICE_SPANS_MULTIPLE_DAYS]: 422,
  [DOMAIN_ERROR.OUTSIDE_OPENING_HOURS]: 422,
  [DOMAIN_ERROR.OUTSIDE_TECHNICIAN_SHIFT]: 422,

  [DOMAIN_ERROR.DEALERSHIP_NOT_FOUND]: 404,
  [DOMAIN_ERROR.VEHICLE_NOT_FOUND]: 404,
  [DOMAIN_ERROR.APPOINTMENT_NOT_FOUND]: 404,
  [DOMAIN_ERROR.SERVICE_NOT_OFFERED]: 422,

  [DOMAIN_ERROR.NO_SKILLED_TECHNICIAN]: 422,
  [DOMAIN_ERROR.NO_CAPABLE_BAY]: 422,

  [DOMAIN_ERROR.NO_QUALIFIED_TECHNICIAN]: 409,
  [DOMAIN_ERROR.NO_BAY_AVAILABLE]: 409,
  [DOMAIN_ERROR.VEHICLE_ALREADY_BOOKED]: 409,
  [DOMAIN_ERROR.SLOT_UNAVAILABLE]: 409,

  [DOMAIN_ERROR.ILLEGAL_STATUS_TRANSITION]: 409,
  [DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION]: 403,

  [DOMAIN_ERROR.IDEMPOTENCY_KEY_REQUIRED]: 400,
  [DOMAIN_ERROR.IDEMPOTENCY_KEY_REUSED]: 422,
  [DOMAIN_ERROR.IDEMPOTENT_REQUEST_IN_FLIGHT]: 409,
};
