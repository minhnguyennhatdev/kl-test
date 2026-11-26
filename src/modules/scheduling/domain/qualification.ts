/**
 * "Qualified" is set containment: the technician must hold every skill the
 * service type demands, and the bay must have every capability it demands.
 *
 * Skills and capabilities are compared as normalised tokens, so `ev_hv` and
 * `EV_HV` are the same thing and a stray space in seed data is not a silent
 * mismatch.
 */

function normalise(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => value.trim().toUpperCase()));
}

export function missingFrom(required: readonly string[], held: readonly string[]): string[] {
  const available = normalise(held);
  return [...normalise(required)].filter((token) => !available.has(token)).sort();
}

export function holdsAll(required: readonly string[], held: readonly string[]): boolean {
  return missingFrom(required, held).length === 0;
}

export interface SkilledTechnician {
  skills: readonly string[];
}

export interface CapableBay {
  capabilities: readonly string[];
}

export interface ServiceRequirements {
  requiredSkills: readonly string[];
  requiredCapabilities: readonly string[];
}

export function isQualified(
  technician: SkilledTechnician,
  service: Pick<ServiceRequirements, 'requiredSkills'>,
): boolean {
  return holdsAll(service.requiredSkills, technician.skills);
}

export function isCapable(
  bay: CapableBay,
  service: Pick<ServiceRequirements, 'requiredCapabilities'>,
): boolean {
  return holdsAll(service.requiredCapabilities, bay.capabilities);
}
