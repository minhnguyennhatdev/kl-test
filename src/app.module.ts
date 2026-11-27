import { Module } from '@nestjs/common';
import { RootModules } from '@configs/root.config.js';
import { CatalogueModule } from '@modules/catalogue/catalogue.module.js';
import { HealthModule } from '@modules/health/health.module.js';
import { SchedulingModule } from '@modules/scheduling/scheduling.module.js';

const FeatureModules = [SchedulingModule, CatalogueModule, HealthModule];

@Module({
  imports: [...RootModules, ...FeatureModules],
})
export class AppModule {}
