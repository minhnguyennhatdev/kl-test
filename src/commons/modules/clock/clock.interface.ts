/**
 * Injected everywhere "now" is needed. Nothing in the domain or the use cases
 * reads the system clock directly, so lead-time, horizon and daylight-saving
 * behaviour are deterministic under test.
 */
export interface IClock {
  now(): Date;
}

export const IClock = Symbol('IClock');
