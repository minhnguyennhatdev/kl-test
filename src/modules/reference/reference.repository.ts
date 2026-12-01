import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, type DataSource } from 'typeorm';
import {
  CustomerEntity,
  DealershipEntity,
  ServiceTypeEntity,
  VehicleEntity,
} from '@databases/postgres/entities.js';
import type {
  DealershipView,
  ReferenceQueryDto,
  ServiceTypeView,
  VehicleView,
} from '@modules/reference/dtos/reference.dto.js';

interface VehicleRow {
  id: string;
  make: string;
  model: string;
  model_year: number | null;
  customer_name: string;
}

@Injectable()
export class ReferenceRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async listDealerships(): Promise<DealershipView[]> {
    const rows = await this.dataSource.getRepository(DealershipEntity).find({
      select: { id: true, name: true, timezone: true },
      order: { name: 'ASC' },
    });

    return rows.map((row) => ({ id: row.id, name: row.name, timezone: row.timezone }));
  }

  async findDealership(dealershipId: string): Promise<DealershipView | undefined> {
    const row = await this.dataSource.getRepository(DealershipEntity).findOne({
      select: { id: true, name: true, timezone: true },
      where: { id: dealershipId },
    });

    return row ? { id: row.id, name: row.name, timezone: row.timezone } : undefined;
  }

  async listServiceTypes(dealershipId: string): Promise<ServiceTypeView[]> {
    const rows = await this.dataSource.getRepository(ServiceTypeEntity).find({
      select: {
        code: true,
        name: true,
        durationMinutes: true,
        requiredSkills: true,
        requiredCapabilities: true,
      },
      where: { dealershipId },
      order: { name: 'ASC' },
    });

    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      durationMinutes: row.durationMinutes,
      requiredSkills: row.requiredSkills,
      requiredCapabilities: row.requiredCapabilities,
    }));
  }

  async listVehicles(dealershipId: string, filter: ReferenceQueryDto): Promise<VehicleView[]> {
    // A vehicle belongs to a customer, and the customer belongs to the
    // dealership; the vehicle row is deliberately tenant-free so one row is one
    // car everywhere (ASM-17).
    const query = this.dataSource
      .createQueryBuilder(VehicleEntity, 'v')
      .innerJoin(CustomerEntity, 'c', 'c.id = v.customerId')
      .select('v.id', 'id')
      .addSelect('v.make', 'make')
      .addSelect('v.model', 'model')
      .addSelect('v.modelYear', 'model_year')
      .addSelect('c.fullName', 'customer_name')
      .where('c.dealershipId = :dealershipId', { dealershipId });

    if (filter.search) {
      const term = `%${filter.search}%`;
      query.andWhere(
        new Brackets((qb) => {
          qb.where('v.make ILIKE :term', { term })
            .orWhere('v.model ILIKE :term')
            .orWhere('c.fullName ILIKE :term');
        }),
      );
    }

    const rows = await query
      .orderBy('c.fullName')
      .addOrderBy('v.make')
      .addOrderBy('v.model')
      .addOrderBy('v.id')
      .limit(filter.limit)
      .getRawMany<VehicleRow>();

    return rows.map((row) => ({
      id: row.id,
      make: row.make,
      model: row.model,
      modelYear: row.model_year,
      customerName: row.customer_name,
    }));
  }
}
