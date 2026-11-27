import { Module } from '@nestjs/common';
import { RootModules } from '@configs/root.config.js';
import { HealthModule } from '@modules/health/health.module.js';
import { ReferenceModule } from '@modules/reference/reference.module.js';
import { SchedulingModule } from '@modules/scheduling/scheduling.module.js';

const FeatureModules = [SchedulingModule, ReferenceModule, HealthModule];

@Module({
  imports: [...RootModules, ...FeatureModules],
})
export class AppModule {}
