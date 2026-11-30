/**
 * Requirement 1 hands the caller's demand over without naming a technician or a
 * bay, so the system picks them. With several qualified technicians and several
 * capable bays that is a matching problem, and the choice is not cosmetic:
 * first-fit fragments the working day, least-loaded levels utilisation, and
 * best-fit preserves contiguous blocks for long jobs.
 *
 * This ships least-loaded-first behind an interface, so the alternatives are a
 * strategy swap rather than a rewrite.
 */
export type AssignmentStrategy = 'LEAST_LOADED' | 'FIRST_FIT';

export interface ResourceCandidate {
  id: string;
  /** Jobs already on this resource that day. The levelling signal. */
  loadCount: number;
}

export interface CandidatePair {
  technicianId: string;
  serviceBayId: string;
}

export function orderCandidates(
  candidates: readonly ResourceCandidate[],
  strategy: AssignmentStrategy = 'LEAST_LOADED',
  preferredId?: string | null,
): ResourceCandidate[] {
  const ordered = [...candidates];

  if (strategy === 'LEAST_LOADED') {
    ordered.sort((a, b) => a.loadCount - b.loadCount || a.id.localeCompare(b.id));
  }

  if (!preferredId) return ordered;

  // ASM-1: a preferred technician is a hint, not a guarantee. It moves to the
  // front of the queue; it never makes an unqualified or busy one eligible.
  const preferred = ordered.findIndex((candidate) => candidate.id === preferredId);
  if (preferred > 0) {
    const [hit] = ordered.splice(preferred, 1);
    ordered.unshift(hit);
  }
  return ordered;
}

/**
 * Pairs to attempt, best first, capped because every attempt past the first
 * costs a savepoint and an insert.
 *
 * The order is a diagonal walk, not a row-major cross product, and that is not a
 * detail. Row-major enumerates every bay for the first technician before trying
 * the second, so a cap of 8 over five technicians and four bays can only ever
 * reach two of them — the workshop refuses bookings while three technicians sit
 * idle. `scripts/race.ts` caught exactly that: availability advertised capacity
 * four and only three of twelve simultaneous bookings got in.
 *
 * Walking the diagonal makes the first `min(technicians, bays)` attempts a
 * perfect matching — every technician and every bay used once — so the cap stops
 * being a cap on the workforce.
 */
export function candidatePairs(
  technicians: readonly ResourceCandidate[],
  bays: readonly ResourceCandidate[],
  limit = 8,
): CandidatePair[] {
  const pairs: CandidatePair[] = [];
  if (technicians.length === 0 || bays.length === 0) return pairs;

  for (let offset = 0; offset < bays.length && pairs.length < limit; offset += 1) {
    for (let index = 0; index < technicians.length && pairs.length < limit; index += 1) {
      pairs.push({
        technicianId: technicians[index].id,
        serviceBayId: bays[(index + offset) % bays.length].id,
      });
    }
  }
  return pairs;
}
