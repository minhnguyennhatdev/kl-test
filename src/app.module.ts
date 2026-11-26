import { Module } from '@nestjs/common';
import { HealthModule } from './api/health/health.module.js';
import { CLOCK } from './domain/shared/clock.js';
import { SystemClock } from './infrastructure/clock/system-clock.js';
import { DatabaseModule } from './infrastructure/database/database.module.js';
import { AppConfigModule } from './platform/config/app-config.module.js';

@Module({
  imports: [AppConfigModule, DatabaseModule, HealthModule],
  providers: [{ provide: CLOCK, useClass: SystemClock }],
  exports: [CLOCK],
})
export class AppModule {}
