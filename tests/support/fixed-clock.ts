import { ClockService } from '@commons/modules/clock/clock.service.js';

/** Test double. Lets a spec sit on a chosen instant, including a DST boundary. */
export class FixedClock extends ClockService {
  constructor(private instant: Date) {
    super();
  }

  override now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = instant;
  }

  advanceMinutes(minutes: number): void {
    this.instant = new Date(this.instant.getTime() + minutes * 60_000);
  }
}
