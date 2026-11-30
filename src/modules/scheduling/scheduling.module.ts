import { Module } from '@nestjs/common';
import { AppointmentRepository } from '@modules/scheduling/appointment.repository.js';
import { AvailabilityController } from '@modules/scheduling/availability.controller.js';
import { AvailabilityRepository } from '@modules/scheduling/availability.repository.js';
import { AvailabilityService } from '@modules/scheduling/availability.service.js';
import { BookingService } from '@modules/scheduling/booking.service.js';
import { SchedulingController } from '@modules/scheduling/scheduling.controller.js';

/**
 * Appointment scheduling — the feature this service exists for.
 *
 *   domain/        pure rules. No Nest decorators, no I/O, no clock reads.
 *   *.service.ts   the use cases, injected by class.
 *   *.repository.ts  the TypeORM reads and writes behind them.
 *   dtos/          Zod schemas: validation, TypeScript types and, later, OpenAPI.
 */
@Module({
  controllers: [SchedulingController, AvailabilityController],
  providers: [BookingService, AvailabilityService, AppointmentRepository, AvailabilityRepository],
  exports: [BookingService, AvailabilityService],
})
export class SchedulingModule {}
