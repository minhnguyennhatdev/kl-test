import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { ROUTER } from '@configs/route.config.js';
import type { AppointmentView } from '@modules/appointment/dtos/appointment.dto.js';
import {
  type BookAppointmentDto,
  appointmentIdSchema,
  bookAppointmentSchema,
} from '@modules/appointment/dtos/book-appointment.dto.js';
import {
  type CancelAppointmentDto,
  cancelAppointmentSchema,
} from '@modules/appointment/dtos/cancel-appointment.dto.js';
import {
  type ListAppointmentsDto,
  listAppointmentsSchema,
} from '@modules/appointment/dtos/list-appointments.dto.js';
import {
  type RescheduleAppointmentDto,
  rescheduleAppointmentSchema,
} from '@modules/appointment/dtos/reschedule-appointment.dto.js';
import { BookingService } from '@modules/appointment/booking.service.js';
import type { RescheduleResult } from '@modules/appointment/appointment.types.js';

interface MutableResponse {
  status(code: number): unknown;
}

@Controller(ROUTER.APPOINTMENTS.default)
export class AppointmentController {
  constructor(private readonly booking: BookingService) {}

  @Post()
  async book(
    @Body({ schema: bookAppointmentSchema }) dto: BookAppointmentDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<AppointmentView> {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENCY_KEY_REQUIRED,
        'An Idempotency-Key header is required so a retry cannot book twice',
      );
    }

    const result = await this.booking.book({
      principalDealershipId: principalDealershipId?.trim() || undefined,
      idempotencyKey: key,
      dealershipId: dto.dealershipId,
      vin: dto.vin,
      serviceTypeCode: dto.serviceTypeCode,
      desiredStart: new Date(dto.desiredStart),
      preferredTechnicianId: dto.preferredTechnicianId,
      notes: dto.notes,
    });

    // A replay created nothing, and saying 201 would be a lie the client may act on.
    response.status(result.replayed ? HttpStatus.OK : HttpStatus.CREATED);
    return result.appointment;
  }

  @Get()
  async list(
    @Query({ schema: listAppointmentsSchema }) filter: ListAppointmentsDto,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<{ appointments: AppointmentView[] }> {
    const appointments = await this.booking.list(
      this.requireDealership(principalDealershipId),
      filter,
    );
    return { appointments };
  }

  @Get(ROUTER.ID)
  async findOne(
    @Param('id', { schema: appointmentIdSchema }) id: string,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<AppointmentView> {
    return this.booking.findById(this.requireDealership(principalDealershipId), id);
  }

  @Patch(ROUTER.ID)
  async reschedule(
    @Param('id', { schema: appointmentIdSchema }) id: string,
    @Body({ schema: rescheduleAppointmentSchema })
    dto: RescheduleAppointmentDto,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<RescheduleResult> {
    return this.booking.reschedule({
      principalDealershipId: principalDealershipId?.trim() || undefined,
      appointmentId: id,
      desiredStart: new Date(dto.desiredStart),
      preferredTechnicianId: dto.preferredTechnicianId,
      notes: dto.notes,
    });
  }

  /**
   * A cancellation is a resource of its own rather than a status PATCH: it is the
   * one lifecycle change a service advisor makes, it is retry-safe, and naming it
   * keeps the general status machine off the public API. It answers 200 rather
   * than 201 because the body is the appointment, not a new resource, and a
   * retried cancellation must look identical to the first.
   */
  @Post(ROUTER.APPOINTMENTS.CANCELLATION)
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Param('id', { schema: appointmentIdSchema }) id: string,
    @Body({ schema: cancelAppointmentSchema }) dto: CancelAppointmentDto,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<AppointmentView> {
    return this.booking.cancel({
      principalDealershipId: principalDealershipId?.trim() || undefined,
      appointmentId: id,
      reason: dto?.reason,
    });
  }

  private requireDealership(principalDealershipId: string | undefined): string {
    const dealershipId = principalDealershipId?.trim();
    if (!dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'An x-dealership-id header is required',
      );
    }
    return dealershipId;
  }
}
