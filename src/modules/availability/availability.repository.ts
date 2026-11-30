import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot } from '@commons/time/time-slot.js';
import {
  DealershipEntity,
  OpeningExceptionEntity,
  OpeningHoursEntity,
  ServiceTypeEntity,
} from '@databases/postgres/entities.js';
import type {
  DealershipCalendar,
  ResourceCalendarQuery,
  ResourceCalendars,
  ServiceContext,
} from '@modules/availability/availability.types.js';

interface IdRow {
  id: string;
}

interface RangeRow {
  technician_id: string | null;
  service_bay_id: string | null;
  starts_at: Date;
  ends_at: Date;
}

/**
 * Five queries, whatever the window. The naive read path asks "is this slot
 * free?" once per candidate start, which for a fortnight at 30-minute
 * granularity is several hundred round trips; this fetches every shift, booking
 * and blackout that touches the window once and lets the domain subtract them.
 *
 * Raw SQL through the DataSource rather than the query builder: every predicate
 * here is a range or array operator (`&&`, `@>`) that TypeORM has no model for.
 */
@Injectable()
export class AvailabilityRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The dealership's calendar and the job being asked about. */
  async loadServiceContext(input: {
    dealershipId: string;
    serviceTypeCode: string;
  }): Promise<ServiceContext> {
    const [calendar, serviceType] = await Promise.all([
      this.loadDealershipCalendar(input.dealershipId),
      this.dataSource.getRepository(ServiceTypeEntity).findOne({
        where: { dealershipId: input.dealershipId, code: input.serviceTypeCode },
      }),
    ]);

    if (!serviceType) {
      throw new DomainError(
        DOMAIN_ERROR.SERVICE_NOT_OFFERED,
        `This dealership does not offer ${input.serviceTypeCode}`,
        {
          serviceTypeCode: input.serviceTypeCode,
          dealershipId: input.dealershipId,
        },
      );
    }

    return {
      ...calendar,
      serviceType: {
        id: serviceType.id,
        code: serviceType.code,
        name: serviceType.name,
        durationMinutes: serviceType.durationMinutes,
        requiredSkills: serviceType.requiredSkills,
        requiredCapabilities: serviceType.requiredCapabilities,
      },
    };
  }

  /** Time zone, turnaround buffer, weekly opening hours and dated exceptions. */
  async loadDealershipCalendar(dealershipId: string): Promise<DealershipCalendar> {
    const dealership = await this.dataSource.getRepository(DealershipEntity).findOne({
      select: { id: true, timezone: true, turnaroundBufferMinutes: true },
      where: { id: dealershipId },
    });

    if (!dealership) {
      throw new DomainError(DOMAIN_ERROR.DEALERSHIP_NOT_FOUND, 'Unknown dealership', {
        dealershipId,
      });
    }

    const [weekly, exceptions] = await Promise.all([
      this.dataSource.getRepository(OpeningHoursEntity).find({
        select: { weekday: true, opens: true, closes: true },
        where: { dealershipId },
      }),
      this.dataSource.getRepository(OpeningExceptionEntity).find({
        select: { onDate: true, isClosed: true, opens: true, closes: true },
        where: { dealershipId },
      }),
    ]);

    return {
      dealership: {
        id: dealership.id,
        timezone: dealership.timezone,
        turnaroundBufferMinutes: dealership.turnaroundBufferMinutes,
      },
      schedule: {
        timezone: dealership.timezone,
        weekly: weekly.map((row) => ({
          weekday: row.weekday,
          opens: row.opens,
          closes: row.closes,
        })),
        exceptions: exceptions.map((row) => ({
          // TypeORM hydrates `date` as `YYYY-MM-DD`, never a Date, so there is
          // no time zone to get wrong here.
          date: String(row.onDate),
          isClosed: row.isClosed,
          opens: row.opens,
          closes: row.closes,
        })),
      },
    };
  }

  /**
   * Every shift, booking and blackout touching the window, in a fixed number of
   * queries whatever the window's size. The subtraction happens in memory.
   */
  async loadCalendars(query: ResourceCalendarQuery): Promise<ResourceCalendars> {
    const [technicians, bays] = await Promise.all([
      this.dataSource.query<IdRow[]>(
        `SELECT id FROM technician
         WHERE dealership_id = $1::uuid
           AND skills @> $2::text[]
         ORDER BY id`,
        [query.dealershipId, query.requiredSkills],
      ),
      this.dataSource.query<IdRow[]>(
        `SELECT id FROM service_bay
         WHERE dealership_id = $1::uuid
           AND capabilities @> $2::text[]
         ORDER BY id`,
        [query.dealershipId, query.requiredCapabilities],
      ),
    ]);

    const technicianIds = technicians.map((row) => row.id);
    const bayIds = bays.map((row) => row.id);

    if (technicianIds.length === 0 || bayIds.length === 0) {
      return {
        technicians: technicianIds.map((id) => ({ id, shifts: [], busy: [] })),
        bays: bayIds.map((id) => ({ id, busy: [] })),
      };
    }

    const [shifts, booked, blackouts] = await Promise.all([
      this.dataSource.query<RangeRow[]>(
        `SELECT technician_id, NULL::uuid AS service_bay_id,
                lower(slot) AS starts_at, upper(slot) AS ends_at
         FROM technician_shift
         WHERE technician_id = ANY($1::uuid[])
           AND slot && $2::tstzrange`,
        [technicianIds, query.windowRange],
      ),
      this.dataSource.query<RangeRow[]>(
        `SELECT technician_id, service_bay_id,
                lower(slot) AS starts_at, upper(slot) AS ends_at
         FROM appointment
         WHERE dealership_id = $1::uuid
           AND status <> 'CANCELLED'
           AND slot && $2::tstzrange`,
        [query.dealershipId, query.windowRange],
      ),
      this.dataSource.query<RangeRow[]>(
        `SELECT technician_id, service_bay_id,
                lower(slot) AS starts_at, upper(slot) AS ends_at
         FROM resource_blackout
         WHERE slot && $1::tstzrange
           AND (technician_id = ANY($2::uuid[])
                OR service_bay_id = ANY($3::uuid[]))`,
        [query.windowRange, technicianIds, bayIds],
      ),
    ]);

    const technicianShifts = groupBy(shifts, (row) => row.technician_id);
    const technicianBusy = groupBy([...booked, ...blackouts], (row) => row.technician_id);
    const bayBusy = groupBy([...booked, ...blackouts], (row) => row.service_bay_id);

    return {
      technicians: technicianIds.map((id) => ({
        id,
        shifts: technicianShifts.get(id) ?? [],
        busy: technicianBusy.get(id) ?? [],
      })),
      bays: bayIds.map((id) => ({ id, busy: bayBusy.get(id) ?? [] })),
    };
  }
}

function groupBy(rows: RangeRow[], key: (row: RangeRow) => string | null): Map<string, TimeSlot[]> {
  const grouped = new Map<string, TimeSlot[]>();
  for (const row of rows) {
    const id = key(row);
    if (!id) continue;
    const slot = TimeSlot.of(row.starts_at, row.ends_at);
    const existing = grouped.get(id);
    if (existing) existing.push(slot);
    else grouped.set(id, [slot]);
  }
  return grouped;
}
