import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { POSTGRES_PROVIDER } from '@databases/postgres/postgres.providers.js';
import type { DB } from '@databases/postgres/schema.js';
import type {
  DealershipView,
  ReferenceQueryDto,
  ServiceTypeView,
  VehicleView,
} from '@modules/reference/dtos/reference.dto.js';
import type { IReferenceRepository } from '@modules/reference/reference.interface.js';

@Injectable()
export class ReferenceRepositoryImplement implements IReferenceRepository {
  constructor(@Inject(POSTGRES_PROVIDER.DB) private readonly db: Kysely<DB>) {}

  async listDealerships(): Promise<DealershipView[]> {
    const rows = await this.db
      .selectFrom('dealership')
      .select(['id', 'name', 'timezone'])
      .orderBy('name')
      .execute();

    return rows.map((row) => ({ id: row.id, name: row.name, timezone: row.timezone }));
  }

  async findDealership(dealershipId: string): Promise<DealershipView | undefined> {
    return this.db
      .selectFrom('dealership')
      .select(['id', 'name', 'timezone'])
      .where('id', '=', dealershipId)
      .executeTakeFirst();
  }

  async listServiceTypes(dealershipId: string): Promise<ServiceTypeView[]> {
    const rows = await this.db
      .selectFrom('service_type')
      .select(['code', 'name', 'duration_minutes', 'required_skills', 'required_capabilities'])
      .where('dealership_id', '=', dealershipId)
      .orderBy('name')
      .execute();

    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      durationMinutes: row.duration_minutes,
      requiredSkills: row.required_skills,
      requiredCapabilities: row.required_capabilities,
    }));
  }

  async listVehicles(dealershipId: string, filter: ReferenceQueryDto): Promise<VehicleView[]> {
    // A vehicle belongs to a customer, and the customer belongs to the
    // dealership; the vehicle row is deliberately tenant-free so one VIN is one
    // car everywhere (ASM-17).
    let query = this.db
      .selectFrom('vehicle as v')
      .innerJoin('customer as c', 'c.id', 'v.customer_id')
      .select(['v.vin', 'v.make', 'v.model', 'v.model_year', 'c.full_name as customer_name'])
      .where('c.dealership_id', '=', dealershipId);

    if (filter.search) {
      const term = `%${filter.search}%`;
      query = query.where((eb) =>
        eb.or([
          eb('v.vin', 'ilike', term),
          eb('v.make', 'ilike', term),
          eb('v.model', 'ilike', term),
          eb('c.full_name', 'ilike', term),
        ]),
      );
    }

    const rows = await query.orderBy('v.vin').limit(filter.limit).execute();

    return rows.map((row) => ({
      vin: row.vin,
      make: row.make,
      model: row.model,
      modelYear: row.model_year,
      customerName: row.customer_name,
    }));
  }
}
