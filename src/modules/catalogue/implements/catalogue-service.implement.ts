import { Inject, Injectable } from '@nestjs/common';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import type {
  DealershipView,
  ServiceTypeView,
  VehicleQueryDto,
  VehicleView,
} from '@modules/catalogue/dtos/catalogue.dto.js';
import {
  ICatalogueRepository,
  type ICatalogueService,
  type ScopedListQuery,
} from '@modules/catalogue/catalogue.interface.js';

/**
 * Reference reads: what a dealership can service, and whose cars it looks after.
 * Unlike availability these do not go stale between read and write, but they are
 * scoped the same way — a principal reads its own dealership and no other.
 */
@Injectable()
export class CatalogueServiceImplement implements ICatalogueService {
  constructor(
    @Inject(ICatalogueRepository)
    private readonly catalogue: ICatalogueRepository,
  ) {}

  async listDealerships(): Promise<DealershipView[]> {
    return this.catalogue.listDealerships();
  }

  async listServiceTypes(query: ScopedListQuery): Promise<ServiceTypeView[]> {
    await this.requireScope(query);
    return this.catalogue.listServiceTypes(query.dealershipId);
  }

  async listVehicles(
    query: ScopedListQuery & { filter: VehicleQueryDto },
  ): Promise<VehicleView[]> {
    await this.requireScope(query);
    return this.catalogue.listVehicles(query.dealershipId, query.filter);
  }

  private async requireScope(query: ScopedListQuery): Promise<void> {
    if (query.principalDealershipId && query.principalDealershipId !== query.dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'You cannot read another dealership’s catalogue',
        { requested: query.dealershipId },
      );
    }

    // Without this an unknown dealership answers 200 with an empty list, which
    // reads as "nothing to service here" rather than "no such dealership".
    if (!(await this.catalogue.exists(query.dealershipId))) {
      throw new DomainError(DOMAIN_ERROR.DEALERSHIP_NOT_FOUND, 'No such dealership', {
        requested: query.dealershipId,
      });
    }
  }
}
