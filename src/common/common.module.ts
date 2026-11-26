import { Global, Module } from '@nestjs/common';
import { CLOCK } from './time/clock.js';
import { SystemClock } from './time/system-clock.js';

/**
 * Cross-cutting providers every feature module may rely on, and that none of them
 * should have to import explicitly. Nothing in here knows about scheduling.
 */
@Global()
@Module({
  providers: [{ provide: CLOCK, useClass: SystemClock }],
  exports: [CLOCK],
})
export class CommonModule {}
