import { Module } from '@nestjs/common';
import { AvailabilityController } from '@modules/availability/availability.controller.js';
import { AvailabilityRepository } from '@modules/availability/availability.repository.js';
import { AvailabilityService } from '@modules/availability/availability.service.js';

/**
 * The advisory read side (ADR 0003): which starts are free, the nearest
 * alternatives to a refused one, and the dealership calendar both are computed
 * from.
 *
 *   domain/            pure rules: opening hours, slot arithmetic.
 *   *.service.ts       the use cases, injected by class.
 *   *.repository.ts    the reads behind them.
 *   dtos/              Zod schemas: validation, TypeScript types and OpenAPI.
 *
 * `AvailabilityService` is the only export. The appointment module reaches
 * dealerships, service types and alternatives through it.
 */
@Module({
  controllers: [AvailabilityController],
  providers: [AvailabilityService, AvailabilityRepository],
  exports: [AvailabilityService],
})
export class AvailabilityModule {}
