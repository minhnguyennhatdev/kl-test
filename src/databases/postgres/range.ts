/**
 * Postgres literal for a half-open range: inclusive lower bound, exclusive upper.
 *
 * Half-open is the whole point. 09:00-10:00 and 10:00-11:00 are adjacent, not
 * overlapping, so consecutive bookings on one technician are legal. Switch to
 * '[]' and every back-to-back booking in the workshop is rejected.
 */
export function halfOpenRange(start: Date, end: Date): string {
  if (!(end > start)) {
    throw new RangeError(
      `Range end ${end.toISOString()} must be after start ${start.toISOString()}`,
    );
  }
  return `["${start.toISOString()}","${end.toISOString()}")`;
}
