/**
 * Every route path in one place, so a controller never carries a string literal
 * and the API surface can be read without opening five files.
 *
 * The health paths are mounted outside the global prefix: an orchestrator probes
 * /healthz, not /api/v1/healthz.
 */
export const ROUTER = {
  ID: '/:id',

  HEALTH: {
    LIVENESS: 'healthz',
    READINESS: 'readyz',
  },

  /** Operational and contract surfaces. Not part of the versioned API. */
  METRICS: 'metrics',
  OPENAPI: 'openapi.json',
  HARNESS: 'harness',

  APPOINTMENTS: {
    default: 'appointments',
    CANCELLATION: ':id/cancellation',
  },

  /** Everything a client needs before it can describe a booking, in one read. */
  REFERENCE: 'reference',

  AVAILABILITY: {
    default: 'dealerships/:dealershipId/availability',
  },
};

/** Paths that must answer without the global prefix. */
export const UNPREFIXED_ROUTES = [
  ROUTER.HEALTH.LIVENESS,
  ROUTER.HEALTH.READINESS,
  ROUTER.METRICS,
  ROUTER.OPENAPI,
  ROUTER.HARNESS,
];
