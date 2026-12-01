import 'dotenv/config';
import { z } from 'zod';

/**
 * Validated once, at import, before Nest builds anything. A bad environment is a
 * startup crash with a precise message rather than a null dereference during the
 * first booking.
 *
 * Unlike the kit this is not logged on boot: the frozen object carries a database
 * URL with credentials in it.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PREFIX: z.string().default('api/v1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  BOOKING_MIN_LEAD_MINUTES: z.coerce.number().int().nonnegative().default(120),
  BOOKING_HORIZON_DAYS: z.coerce.number().int().positive().default(90),
  BOOKING_MAX_CANDIDATE_PAIRS: z.coerce.number().int().positive().default(8),
  BOOKING_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(500),
  BOOKING_PLAN_ATTEMPTS: z.coerce.number().int().positive().default(3),
  AVAILABILITY_GRANULARITY_MINUTES: z.coerce.number().int().positive().default(30),
  AVAILABILITY_MAX_WINDOW_DAYS: z.coerce.number().int().positive().default(14),
  AVAILABILITY_ALTERNATIVES: z.coerce.number().int().nonnegative().default(3),
  AVAILABILITY_ALTERNATIVE_HORIZON_DAYS: z.coerce.number().int().positive().default(3),
});

function load() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${detail}`);
  }
  return parsed.data;
}

const env = load();

export const config = Object.freeze({
  SERVICE: 'service-scheduler',
  NODE_ENV: env.NODE_ENV,
  IS_PRODUCTION: env.NODE_ENV === 'production',
  PORT: env.PORT,
  PREFIX: env.PREFIX,
  LOG_LEVEL: env.LOG_LEVEL,

  POSTGRES: {
    URI: env.DATABASE_URL,
    POOL_MAX: env.DATABASE_POOL_MAX,
    STATEMENT_TIMEOUT_MS: env.DATABASE_STATEMENT_TIMEOUT_MS,
  },

  BOOKING: {
    MIN_LEAD_MINUTES: env.BOOKING_MIN_LEAD_MINUTES,
    HORIZON_DAYS: env.BOOKING_HORIZON_DAYS,
    // Every attempt past the first costs a savepoint and an insert. A feasible
    // pair beyond this cap is never tried — see the known limits in docs/system-design.md §8.
    MAX_CANDIDATE_PAIRS: env.BOOKING_MAX_CANDIDATE_PAIRS,
    // How long one insert may wait on a contended slot before giving up and
    // trying the next technician. Must stay well under the statement timeout.
    LOCK_TIMEOUT_MS: env.BOOKING_LOCK_TIMEOUT_MS,
    // How many times a booking may re-read candidates after losing every pair
    // it had. Each pass is a fresh look at a workshop that has moved on.
    PLAN_ATTEMPTS: env.BOOKING_PLAN_ATTEMPTS,
  },

  AVAILABILITY: {
    GRANULARITY_MINUTES: env.AVAILABILITY_GRANULARITY_MINUTES,
    MAX_WINDOW_DAYS: env.AVAILABILITY_MAX_WINDOW_DAYS,
    ALTERNATIVES: env.AVAILABILITY_ALTERNATIVES,
    ALTERNATIVE_HORIZON_DAYS: env.AVAILABILITY_ALTERNATIVE_HORIZON_DAYS,
  },
});
