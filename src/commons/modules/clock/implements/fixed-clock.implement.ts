import type { IClock } from '@commons/modules/clock/clock.interface.js';

/** Test double. Lets a spec sit on a chosen instant, including a DST boundary. */
export class FixedClockImplement implements IClock {
  constructor(private instant: Date) {}

  now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = instant;
  }

  advanceMinutes(minutes: number): void {
    this.instant = new Date(this.instant.getTime() + minutes * 60_000);
  }
}
