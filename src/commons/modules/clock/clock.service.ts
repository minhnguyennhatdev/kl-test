import type { Provider } from '@nestjs/common';
import { IClock } from '@commons/modules/clock/clock.interface.js';
import { SystemClockImplement } from '@commons/modules/clock/implements/system-clock.implement.js';

export const ClockService: Provider = {
  provide: IClock,
  useClass: SystemClockImplement,
};
