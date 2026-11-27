import type {
  DealershipView,
  ReferenceQueryDto,
  ReferenceView,
  ServiceTypeView,
  VehicleView,
} from '@modules/reference/dtos/reference.dto.js';

export interface ReferenceQuery {
  dealershipId?: string;
  filter: ReferenceQueryDto;
}

export interface IReferenceService {
  load(query: ReferenceQuery): Promise<ReferenceView>;
}

export const IReferenceService = Symbol('IReferenceService');

export interface IReferenceRepository {
  listDealerships(): Promise<DealershipView[]>;
  findDealership(dealershipId: string): Promise<DealershipView | undefined>;
  listServiceTypes(dealershipId: string): Promise<ServiceTypeView[]>;
  listVehicles(dealershipId: string, filter: ReferenceQueryDto): Promise<VehicleView[]>;
}

export const IReferenceRepository = Symbol('IReferenceRepository');
