import { Injectable } from '@nestjs/common';

/**
 * Injected everywhere "now" is needed. Nothing in the domain or the use cases
 * reads the system clock directly, so lead-time, horizon and daylight-saving
 * behaviour are deterministic under test (see `tests/support/fixed-clock.ts`).
 */
@Injectable()
export class ClockService {
  now(): Date {
    return new Date();
  }
}
