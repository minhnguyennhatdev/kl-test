import { Inject, Injectable } from '@nestjs/common';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import type { ReferenceView } from '@modules/reference/dtos/reference.dto.js';
import {
  IReferenceRepository,
  type IReferenceService,
  type ReferenceQuery,
} from '@modules/reference/reference.interface.js';

/**
 * Everything a client needs before it can describe a booking, in one read.
 *
 * Scope comes from the principal header alone rather than a path parameter, so
 * there is no pair to disagree and no 403 to serve: a caller sees its own
 * dealership or, with no scope at all, just the list of dealerships it could
 * claim. None of it goes stale between read and write — unlike availability,
 * nothing here is a booking decision.
 */
@Injectable()
export class ReferenceServiceImplement implements IReferenceService {
  constructor(
    @Inject(IReferenceRepository)
    private readonly reference: IReferenceRepository,
  ) {}

  async load(query: ReferenceQuery): Promise<ReferenceView> {
    const dealerships = await this.reference.listDealerships();

    if (!query.dealershipId) {
      return { dealerships, dealership: null, serviceTypes: [], vehicles: [] };
    }

    const dealership = await this.reference.findDealership(query.dealershipId);

    // Without this an unknown scope answers 200 with empty lists, which reads as
    // "this dealership services nothing" rather than "no such dealership".
    if (!dealership) {
      throw new DomainError(DOMAIN_ERROR.DEALERSHIP_NOT_FOUND, 'No such dealership', {
        requested: query.dealershipId,
      });
    }

    const [serviceTypes, vehicles] = await Promise.all([
      this.reference.listServiceTypes(dealership.id),
      this.reference.listVehicles(dealership.id, query.filter),
    ]);

    return { dealerships, dealership, serviceTypes, vehicles };
  }
}
