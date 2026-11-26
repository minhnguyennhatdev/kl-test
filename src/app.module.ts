import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { SchedulingModule } from './scheduling/scheduling.module.js';

@Module({
  imports: [AppConfigModule, CommonModule, DatabaseModule, SchedulingModule, HealthModule],
})
export class AppModule {}
