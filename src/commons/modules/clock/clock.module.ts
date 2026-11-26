import { Global, Module } from '@nestjs/common';
import { IClock } from '@commons/modules/clock/clock.interface.js';
import { ClockService } from '@commons/modules/clock/clock.service.js';

@Global()
@Module({
  providers: [ClockService],
  exports: [IClock],
})
export class ClockModule {}
