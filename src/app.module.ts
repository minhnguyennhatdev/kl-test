import { Module } from '@nestjs/common';
import { RootModules } from '@configs/root.config.js';
import { AppointmentModule } from '@modules/appointment/appointment.module.js';
import { AvailabilityModule } from '@modules/availability/availability.module.js';
import { HealthModule } from '@modules/health/health.module.js';
import { ReferenceModule } from '@modules/reference/reference.module.js';

const FeatureModules = [AppointmentModule, AvailabilityModule, ReferenceModule, HealthModule];

@Module({
  imports: [...RootModules, ...FeatureModules],
})
export class AppModule {}
