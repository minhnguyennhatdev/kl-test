import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { ROUTER } from '@configs/route.config.js';
import {
  type AvailabilityQueryDto,
  type AvailabilityView,
  availabilityQuerySchema,
  dealershipIdSchema,
} from '@modules/scheduling/dtos/availability.dto.js';
import { IAvailabilityService } from '@modules/scheduling/scheduling.interface.js';

/**
 * The advisory half of the API (ADR 0003). Everything here may be stale by the
 * time the caller acts on it; `POST /appointments` is the only authority.
 */
@Controller(ROUTER.AVAILABILITY.default)
export class AvailabilityController {
  constructor(
    @Inject(IAvailabilityService)
    private readonly availability: IAvailabilityService,
  ) {}

  @Get()
  async search(
    @Param('dealershipId', { schema: dealershipIdSchema }) dealershipId: string,
    @Query({ schema: availabilityQuerySchema }) query: AvailabilityQueryDto,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<AvailabilityView> {
    return this.availability.search({
      principalDealershipId: principalDealershipId?.trim() || undefined,
      dealershipId,
      serviceTypeCode: query.serviceTypeCode,
      from: new Date(query.from),
      to: new Date(query.to),
      granularityMinutes: query.granularityMinutes,
      limit: query.limit,
      offset: query.offset,
    });
  }
}
