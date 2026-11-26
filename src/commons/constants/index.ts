export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const SECONDS_TO_MILLISECONDS = {
  TWO: 2_000,
  FIVE: 5_000,
  TEN: 10_000,
};

/** ISO-8601 weekday numbering, as stored in `opening_hours.weekday`. */
export const WEEKDAY = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 7,
} as const;

/** Postgres SQLSTATEs the booking path has to tell apart. */
export const PG_ERROR = {
  EXCLUSION_VIOLATION: '23P01',
  CHECK_VIOLATION: '23514',
  UNIQUE_VIOLATION: '23505',
  IN_FAILED_TRANSACTION: '25P02',
  DEADLOCK_DETECTED: '40P01',
  LOCK_NOT_AVAILABLE: '55P03',
  QUERY_CANCELED: '57014',
} as const;
