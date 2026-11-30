import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, type DataSource } from 'typeorm';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { TimeSlot } from '@commons/time/time-slot.js';
import {
  AppointmentEntity,
  DealershipEntity,
  OpeningExceptionEntity,
  OpeningHoursEntity,
  ResourceBlackoutEntity,
  ServiceBayEntity,
  ServiceTypeEntity,
  TechnicianEntity,
  TechnicianShiftEntity,
} from '@databases/postgres/entities.js';
import type {
  DealershipCalendar,
  ResourceCalendarQuery,
  ResourceCalendars,
  ServiceContext,
} from '@modules/availability/availability.types.js';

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
 * Plain lookups use entity repositories; the five calendar reads use the query
 * builder. Range and array operators (`&&`, `@>`) have no TypeORM operator, so
 * those predicates are written as expressions inside `where`, with named
 * parameters like every other condition.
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
    const [technicianIds, bayIds] = await Promise.all([
      this.dataSource
        .getRepository(TechnicianEntity)
        .createQueryBuilder('t')
        .select('t.id', 'id')
        .where('t.dealershipId = :dealershipId', { dealershipId: query.dealershipId })
        .andWhere('t.skills @> CAST(:skills AS text[])', { skills: query.requiredSkills })
        .orderBy('t.id')
        .getRawMany<{ id: string }>()
        .then((rows) => rows.map((row) => row.id)),
      this.dataSource
        .getRepository(ServiceBayEntity)
        .createQueryBuilder('b')
        .select('b.id', 'id')
        .where('b.dealershipId = :dealershipId', { dealershipId: query.dealershipId })
        .andWhere('b.capabilities @> CAST(:capabilities AS text[])', {
          capabilities: query.requiredCapabilities,
        })
        .orderBy('b.id')
        .getRawMany<{ id: string }>()
        .then((rows) => rows.map((row) => row.id)),
    ]);

    if (technicianIds.length === 0 || bayIds.length === 0) {
      return {
        technicians: technicianIds.map((id) => ({ id, shifts: [], busy: [] })),
        bays: bayIds.map((id) => ({ id, busy: [] })),
      };
    }

    const window = { window: query.windowRange };

    const [shifts, booked, blackouts] = await Promise.all([
      this.dataSource
        .getRepository(TechnicianShiftEntity)
        .createQueryBuilder('s')
        .select('s.technicianId', 'technician_id')
        .addSelect('NULL::uuid', 'service_bay_id')
        .addSelect('lower(s.slot)', 'starts_at')
        .addSelect('upper(s.slot)', 'ends_at')
        .where('s.technicianId IN (:...technicianIds)', { technicianIds })
        .andWhere('s.slot && CAST(:window AS tstzrange)', window)
        .getRawMany<RangeRow>(),
      this.dataSource
        .getRepository(AppointmentEntity)
        .createQueryBuilder('a')
        .select('a.technicianId', 'technician_id')
        .addSelect('a.serviceBayId', 'service_bay_id')
        .addSelect('lower(a.slot)', 'starts_at')
        .addSelect('upper(a.slot)', 'ends_at')
        .where('a.dealershipId = :dealershipId', { dealershipId: query.dealershipId })
        .andWhere("a.status <> 'CANCELLED'")
        .andWhere('a.slot && CAST(:window AS tstzrange)', window)
        .getRawMany<RangeRow>(),
      this.dataSource
        .getRepository(ResourceBlackoutEntity)
        .createQueryBuilder('bl')
        .select('bl.technicianId', 'technician_id')
        .addSelect('bl.serviceBayId', 'service_bay_id')
        .addSelect('lower(bl.slot)', 'starts_at')
        .addSelect('upper(bl.slot)', 'ends_at')
        .where('bl.slot && CAST(:window AS tstzrange)', window)
        .andWhere(
          new Brackets((either) =>
            either
              .where('bl.technicianId IN (:...technicianIds)', { technicianIds })
              .orWhere('bl.serviceBayId IN (:...bayIds)', { bayIds }),
          ),
        )
        .getRawMany<RangeRow>(),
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
