import { Module } from '@nestjs/common';
import { RootModules } from '@configs/root.config.js';
import { HealthModule } from '@modules/health/health.module.js';
import { SchedulingModule } from '@modules/scheduling/scheduling.module.js';

const FeatureModules = [SchedulingModule, HealthModule];

@Module({
  imports: [...RootModules, ...FeatureModules],
})
export class AppModule {}
