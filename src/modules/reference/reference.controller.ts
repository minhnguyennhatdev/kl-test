import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { ROUTER } from '@configs/route.config.js';
import {
  type ReferenceQueryDto,
  type ReferenceView,
  referenceQuerySchema,
} from '@modules/reference/dtos/reference.dto.js';
import { IReferenceService } from '@modules/reference/reference.interface.js';

/**
 * The reference data a booking is assembled from, in one read. Without it a
 * client hard-codes dealership ids, service codes and VINs, which is how a
 * client and the database quietly stop agreeing.
 */
@Controller(ROUTER.REFERENCE)
export class ReferenceController {
  constructor(
    @Inject(IReferenceService)
    private readonly reference: IReferenceService,
  ) {}

  @Get()
  async load(
    @Query({ schema: referenceQuerySchema }) filter: ReferenceQueryDto,
    @Headers('x-dealership-id') dealershipId: string | undefined,
  ): Promise<ReferenceView> {
    return this.reference.load({
      dealershipId: dealershipId?.trim() || undefined,
      filter,
    });
  }
}
