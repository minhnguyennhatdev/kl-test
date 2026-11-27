import type {
  DealershipView,
  ServiceTypeView,
  VehicleQueryDto,
  VehicleView,
} from '@modules/catalogue/dtos/catalogue.dto.js';

export interface ScopedListQuery {
  principalDealershipId?: string;
  dealershipId: string;
}

export interface ICatalogueService {
  listDealerships(): Promise<DealershipView[]>;
  listServiceTypes(query: ScopedListQuery): Promise<ServiceTypeView[]>;
  listVehicles(query: ScopedListQuery & { filter: VehicleQueryDto }): Promise<VehicleView[]>;
}

export const ICatalogueService = Symbol('ICatalogueService');

export interface ICatalogueRepository {
  listDealerships(): Promise<DealershipView[]>;
  listServiceTypes(dealershipId: string): Promise<ServiceTypeView[]>;
  listVehicles(dealershipId: string, filter: VehicleQueryDto): Promise<VehicleView[]>;
  exists(dealershipId: string): Promise<boolean>;
}

export const ICatalogueRepository = Symbol('ICatalogueRepository');
