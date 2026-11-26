import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { ROUTER } from '@configs/route.config.js';
import type { AppointmentView } from '@modules/scheduling/dtos/appointment.dto.js';
import {
  type BookAppointmentDto,
  appointmentIdSchema,
  bookAppointmentSchema,
} from '@modules/scheduling/dtos/book-appointment.dto.js';
import { IBookingService } from '@modules/scheduling/scheduling.interface.js';

interface MutableResponse {
  status(code: number): unknown;
}

@Controller(ROUTER.APPOINTMENTS.default)
export class SchedulingController {
  constructor(@Inject(IBookingService) private readonly booking: IBookingService) {}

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

  @Get(ROUTER.ID)
  async findOne(
    @Param('id', { schema: appointmentIdSchema }) id: string,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<AppointmentView> {
    const dealershipId = principalDealershipId?.trim();
    if (!dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'An x-dealership-id header is required',
      );
    }
    return this.booking.findById(dealershipId, id);
  }
}
