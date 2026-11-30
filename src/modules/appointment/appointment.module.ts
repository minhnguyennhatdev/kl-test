import { Module } from '@nestjs/common';
import { AppointmentController } from '@modules/appointment/appointment.controller.js';
import { AppointmentRepository } from '@modules/appointment/appointment.repository.js';
import { AppointmentService } from '@modules/appointment/appointment.service.js';
import { AvailabilityModule } from '@modules/availability/availability.module.js';

/**
 * The authoritative write side (ADR 0003): book, reschedule, cancel and read
 * appointments.
 *
 *   domain/            pure rules: booking policy, status machine, assignment.
 *   *.service.ts       the use cases, injected by class.
 *   *.repository.ts    the transactions behind them.
 *   dtos/              Zod schemas: validation, TypeScript types and OpenAPI.
 *
 * Depends on `AvailabilityModule`, never the other way round.
 */
@Module({
  imports: [AvailabilityModule],
  controllers: [AppointmentController],
  providers: [AppointmentService, AppointmentRepository],
  exports: [AppointmentService],
})
export class AppointmentModule {}
