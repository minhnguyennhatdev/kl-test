import { Module } from '@nestjs/common';
import { SchedulingController } from '@modules/scheduling/scheduling.controller.js';
import {
  AppointmentRepository,
  BookingService,
} from '@modules/scheduling/scheduling.service.js';
import { IBookingService } from '@modules/scheduling/scheduling.interface.js';

/**
 * Appointment scheduling — the feature this service exists for.
 *
 *   domain/      pure rules. No Nest decorators, no I/O, no clock reads.
 *   implements/  the concrete service and repository behind their tokens.
 *   dtos/        Zod schemas: validation, TypeScript types and, later, OpenAPI.
 */
@Module({
  controllers: [SchedulingController],
  providers: [BookingService, AppointmentRepository],
  exports: [IBookingService],
})
export class SchedulingModule {}
