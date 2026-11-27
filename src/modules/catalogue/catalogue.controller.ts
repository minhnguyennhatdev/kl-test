import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { ROUTER } from '@configs/route.config.js';
import {
  type DealershipList,
  type ServiceTypeList,
  type VehicleList,
  type VehicleQueryDto,
  dealershipIdSchema,
  vehicleQuerySchema,
} from '@modules/catalogue/dtos/catalogue.dto.js';
import { ICatalogueService } from '@modules/catalogue/catalogue.interface.js';

/**
 * The reference data a booking is assembled from. Without it a client has to
 * hard-code dealership ids, service codes and VINs, which is how a demo client
 * and a real one quietly stop agreeing with the database.
 */
@Controller(ROUTER.DEALERSHIPS.default)
export class CatalogueController {
  constructor(
    @Inject(ICatalogueService)
    private readonly catalogue: ICatalogueService,
  ) {}

  /**
   * Unscoped on purpose: a client has to discover a dealership before it can
   * send a scope header for one. A real deployment reads the principal's own
   * dealership from the token and drops this (ASM-13).
   */
  @Get()
  async dealerships(): Promise<DealershipList> {
    return { dealerships: await this.catalogue.listDealerships() };
  }

  @Get(ROUTER.DEALERSHIPS.SERVICE_TYPES)
  async serviceTypes(
    @Param('dealershipId', { schema: dealershipIdSchema }) dealershipId: string,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<ServiceTypeList> {
    return {
      serviceTypes: await this.catalogue.listServiceTypes({
        principalDealershipId: principalDealershipId?.trim() || undefined,
        dealershipId,
      }),
    };
  }

  @Get(ROUTER.DEALERSHIPS.VEHICLES)
  async vehicles(
    @Param('dealershipId', { schema: dealershipIdSchema }) dealershipId: string,
    @Query({ schema: vehicleQuerySchema }) filter: VehicleQueryDto,
    @Headers('x-dealership-id') principalDealershipId: string | undefined,
  ): Promise<VehicleList> {
    return {
      vehicles: await this.catalogue.listVehicles({
        principalDealershipId: principalDealershipId?.trim() || undefined,
        dealershipId,
        filter,
      }),
    };
  }
}
