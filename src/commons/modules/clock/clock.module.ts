import { Global, Module } from '@nestjs/common';
import { ClockService } from '@commons/modules/clock/clock.service.js';

@Global()
@Module({
  providers: [ClockService],
  exports: [ClockService],
})
export class ClockModule {}
