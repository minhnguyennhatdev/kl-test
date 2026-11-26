/**
 * Injected everywhere "now" is needed. Nothing in the domain or application
 * layers reads the system clock directly, so lead-time, horizon and
 * daylight-saving behaviour are deterministic under test.
 */
export interface Clock {
  now(): Date;
}

export const CLOCK = Symbol('CLOCK');

export class FixedClock implements Clock {
  constructor(private instant: Date) {}

  now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = instant;
  }
}
