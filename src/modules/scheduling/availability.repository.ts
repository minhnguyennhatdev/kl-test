import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';
import type {
  ResourceCalendarQuery,
  ResourceCalendars,
} from '@modules/scheduling/scheduling.types.js';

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
