import { z } from 'zod';

export const APP_ENV = Symbol('APP_ENV');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  BOOKING_MIN_LEAD_MINUTES: z.coerce.number().int().nonnegative().default(120),
  BOOKING_HORIZON_DAYS: z.coerce.number().int().positive().default(90),
  AVAILABILITY_GRANULARITY_MINUTES: z.coerce.number().int().positive().default(30),
  AVAILABILITY_MAX_WINDOW_DAYS: z.coerce.number().int().positive().default(14),
});

export type AppEnv = z.infer<typeof envSchema>;

let validated: AppEnv | undefined;

/** Wired into ConfigModule.forRoot({ validate }). Fails fast on a bad environment. */
export function validateEnv(raw: Record<string, unknown>): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${detail}`);
  }
  validated = result.data;
  return result.data;
}

export function appEnv(): AppEnv {
  if (!validated) {
    throw new Error('Configuration has not been validated yet');
  }
  return validated;
}
