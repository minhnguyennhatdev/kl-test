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
 * Pairs to attempt, best first. The list is capped because every attempt past
 * the first costs a savepoint and an insert, and a run of conflicts means the
 * slot is genuinely contended rather than one unlucky pair.
 */
export function candidatePairs(
  technicians: readonly ResourceCandidate[],
  bays: readonly ResourceCandidate[],
  limit = 8,
): CandidatePair[] {
  const pairs: CandidatePair[] = [];
  for (const technician of technicians) {
    for (const bay of bays) {
      if (pairs.length >= limit) return pairs;
      pairs.push({ technicianId: technician.id, serviceBayId: bay.id });
    }
  }
  return pairs;
}
