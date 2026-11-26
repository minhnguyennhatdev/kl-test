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

  APPOINTMENTS: {
    default: 'appointments',
    CANCELLATION: ':id/cancellation',
  },

  AVAILABILITY: {
    default: 'dealerships/:dealershipId/availability',
  },
};

/** Paths that must answer without the global prefix. */
export const UNPREFIXED_ROUTES = [ROUTER.HEALTH.LIVENESS, ROUTER.HEALTH.READINESS];
