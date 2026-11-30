import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';
import type { DataSource } from 'typeorm';
import type { HttpRequestSample, MetricsSnapshot } from '@commons/modules/metrics/metrics.types.js';

/** Bay utilisation is a query, so a scrape cannot be allowed to become one per second. */
const UTILISATION_TTL_MS = 10_000;

interface UtilisationRow {
  dealership_id: string;
  capacity_minutes: string | number | null;
  booked_minutes: string | number | null;
}

/**
 * The domain numbers an on-call engineer would actually alert on. Callers see
 * domain verbs only, so no use case imports a metrics library.
 */
@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);
  private readonly registry = new Registry();

  private readonly httpDuration: Histogram<'method' | 'route' | 'status'>;
  private readonly appointments: Counter<'service_type'>;
  private readonly conflicts: Counter<'reason'>;
  private readonly availabilityDuration: Histogram<string>;
  private readonly utilisation: Gauge<'dealership'>;

  private utilisationComputedAt = 0;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {
    collectDefaultMetrics({ register: this.registry });

    this.httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request latency. Rate, errors and duration come from this one series.',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.appointments = new Counter({
      name: 'appointments_created_total',
      help: 'Appointments confirmed, by service type.',
      labelNames: ['service_type'],
      registers: [this.registry],
    });

    this.conflicts = new Counter({
      name: 'booking_conflicts_total',
      help: 'Bookings refused, by problem+json type. The reason is the alert.',
      labelNames: ['reason'],
      registers: [this.registry],
    });

    this.availabilityDuration = new Histogram({
      name: 'availability_search_duration_seconds',
      help: 'Time to answer an availability search.',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [this.registry],
    });

    this.utilisation = new Gauge({
      name: 'bay_utilisation_ratio',
      help: 'Booked bay-minutes over available bay-minutes, for the dealership-local day.',
      labelNames: ['dealership'],
      registers: [this.registry],
      collect: async () => {
        await this.refreshUtilisation();
      },
    });
  }

  httpRequest(sample: HttpRequestSample): void {
    this.httpDuration.observe(
      { method: sample.method, route: sample.route, status: String(sample.status) },
      sample.durationSeconds,
    );
  }

  appointmentCreated(serviceTypeCode: string): void {
    this.appointments.inc({ service_type: serviceTypeCode });
  }

  /**
   * A booking the workshop refused, labelled with the problem+json `type`. A
   * spike in `slot-unavailable` means availability data is going stale; a spike
   * in `no-bay-available` means one resource is hot. They are different pages.
   */
  bookingConflict(reason: string): void {
    this.conflicts.inc({ reason });
  }

  availabilitySearch(durationSeconds: number): void {
    this.availabilityDuration.observe(durationSeconds);
  }

  async render(): Promise<MetricsSnapshot> {
    return { contentType: this.registry.contentType, body: await this.registry.metrics() };
  }

  /**
   * The business number, not a machine number: how much of the workshop's sellable
   * day is sold. Computed per dealership in its own time zone, because "today" in
   * Reading and "today" in UTC are not the same day for half the year.
   */
  private async refreshUtilisation(): Promise<void> {
    const now = Date.now();
    if (now - this.utilisationComputedAt < UTILISATION_TTL_MS) return;
    this.utilisationComputedAt = now;

    try {
      const rows: UtilisationRow[] = await this.dataSource.query(`
        SELECT d.id AS dealership_id,
               COALESCE(open.minutes, 0) * bays.n AS capacity_minutes,
               COALESCE(booked.minutes, 0)        AS booked_minutes
        FROM dealership d
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS n FROM service_bay b WHERE b.dealership_id = d.id
        ) bays
        LEFT JOIN LATERAL (
          SELECT sum(extract(epoch FROM (oh.closes - oh.opens))) / 60 AS minutes
          FROM opening_hours oh
          WHERE oh.dealership_id = d.id
            AND oh.weekday = extract(isodow FROM (now() AT TIME ZONE d.timezone))::int
        ) open ON true
        LEFT JOIN LATERAL (
          SELECT sum(extract(epoch FROM (upper(a.slot) - lower(a.slot)))) / 60 AS minutes
          FROM appointment a
          WHERE a.dealership_id = d.id
            AND a.status <> 'CANCELLED'
            AND a.slot && tstzrange(
                  date_trunc('day', now() AT TIME ZONE d.timezone) AT TIME ZONE d.timezone,
                  (date_trunc('day', now() AT TIME ZONE d.timezone) + interval '1 day')
                    AT TIME ZONE d.timezone,
                  '[)')
        ) booked ON true
      `);

      this.utilisation.reset();
      for (const row of rows) {
        const capacity = Number(row.capacity_minutes ?? 0);
        if (capacity <= 0) continue;
        this.utilisation.set(
          { dealership: row.dealership_id },
          Number(row.booked_minutes ?? 0) / capacity,
        );
      }
    } catch (error) {
      // A scrape must not fail because the database is busy. The gauge keeps its
      // last value, and the database itself is already reported by /readyz.
      this.logger.warn(`Could not compute bay utilisation: ${String(error)}`);
    }
  }
}
