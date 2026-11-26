import { Module } from '@nestjs/common';
import { AvailabilityController } from '@modules/scheduling/availability.controller.js';
import { SchedulingController } from '@modules/scheduling/scheduling.controller.js';
import {
  AppointmentRepository,
  AvailabilityRepository,
  AvailabilityService,
  BookingService,
} from '@modules/scheduling/scheduling.service.js';
import { IAvailabilityService, IBookingService } from '@modules/scheduling/scheduling.interface.js';

/**
 * Appointment scheduling — the feature this service exists for.
 *
 *   domain/      pure rules. No Nest decorators, no I/O, no clock reads.
 *   implements/  the concrete services and repositories behind their tokens.
 *   dtos/        Zod schemas: validation, TypeScript types and, later, OpenAPI.
 */
@Module({
  controllers: [SchedulingController, AvailabilityController],
  providers: [BookingService, AvailabilityService, AppointmentRepository, AvailabilityRepository],
  exports: [IBookingService, IAvailabilityService],
})
export class SchedulingModule {}
