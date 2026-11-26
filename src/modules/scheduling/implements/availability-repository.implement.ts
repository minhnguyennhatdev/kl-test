import { Inject, Injectable } from '@nestjs/common';
import { type Kysely, sql } from 'kysely';
import { POSTGRES_PROVIDER } from '@databases/postgres/postgres.providers.js';
import type { DB } from '@databases/postgres/schema.js';
import { TimeSlot } from '@modules/scheduling/domain/time-slot.js';
import type {
  IAvailabilityRepository,
  ResourceCalendarQuery,
  ResourceCalendars,
} from '@modules/scheduling/scheduling.interface.js';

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
 */
@Injectable()
export class AvailabilityRepositoryImplement implements IAvailabilityRepository {
  constructor(@Inject(POSTGRES_PROVIDER.DB) private readonly db: Kysely<DB>) {}

  async loadCalendars(query: ResourceCalendarQuery): Promise<ResourceCalendars> {
    const [technicians, bays] = await Promise.all([
      sql<IdRow>`
        SELECT id FROM technician
        WHERE dealership_id = ${query.dealershipId}::uuid
          AND skills @> ${query.requiredSkills}::text[]
        ORDER BY id
      `.execute(this.db),
      sql<IdRow>`
        SELECT id FROM service_bay
        WHERE dealership_id = ${query.dealershipId}::uuid
          AND capabilities @> ${query.requiredCapabilities}::text[]
        ORDER BY id
      `.execute(this.db),
    ]);

    const technicianIds = technicians.rows.map((row) => row.id);
    const bayIds = bays.rows.map((row) => row.id);

    if (technicianIds.length === 0 || bayIds.length === 0) {
      return {
        technicians: technicianIds.map((id) => ({ id, shifts: [], busy: [] })),
        bays: bayIds.map((id) => ({ id, busy: [] })),
      };
    }

    const [shifts, booked, blackouts] = await Promise.all([
      sql<RangeRow>`
        SELECT technician_id, NULL::uuid AS service_bay_id,
               lower(slot) AS starts_at, upper(slot) AS ends_at
        FROM technician_shift
        WHERE technician_id = ANY(${technicianIds}::uuid[])
          AND slot && ${query.windowRange}::tstzrange
      `.execute(this.db),
      sql<RangeRow>`
        SELECT technician_id, service_bay_id,
               lower(slot) AS starts_at, upper(slot) AS ends_at
        FROM appointment
        WHERE dealership_id = ${query.dealershipId}::uuid
          AND status <> 'CANCELLED'
          AND slot && ${query.windowRange}::tstzrange
      `.execute(this.db),
      sql<RangeRow>`
        SELECT technician_id, service_bay_id,
               lower(slot) AS starts_at, upper(slot) AS ends_at
        FROM resource_blackout
        WHERE slot && ${query.windowRange}::tstzrange
          AND (technician_id = ANY(${technicianIds}::uuid[])
               OR service_bay_id = ANY(${bayIds}::uuid[]))
      `.execute(this.db),
    ]);

    const technicianShifts = groupBy(shifts.rows, (row) => row.technician_id);
    const technicianBusy = groupBy([...booked.rows, ...blackouts.rows], (row) => row.technician_id);
    const bayBusy = groupBy([...booked.rows, ...blackouts.rows], (row) => row.service_bay_id);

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
