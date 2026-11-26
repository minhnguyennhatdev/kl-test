import { Injectable } from '@nestjs/common';
import type { IClock } from '@commons/modules/clock/clock.interface.js';

@Injectable()
export class SystemClockImplement implements IClock {
  now(): Date {
    return new Date();
  }
}
