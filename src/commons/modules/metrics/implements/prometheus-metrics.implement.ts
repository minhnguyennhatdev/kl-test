import { Inject, Injectable, Logger } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';
import { type Kysely, sql } from 'kysely';
import type {
  HttpRequestSample,
  IMetrics,
  MetricsSnapshot,
} from '@commons/modules/metrics/metrics.interface.js';
import { POSTGRES_PROVIDER } from '@databases/postgres/postgres.providers.js';
import type { DB } from '@databases/postgres/schema.js';

/** Bay utilisation is a query, so a scrape cannot be allowed to become one per second. */
const UTILISATION_TTL_MS = 10_000;

interface UtilisationRow {
  dealership_id: string;
  capacity_minutes: string | number | null;
  booked_minutes: string | number | null;
}

@Injectable()
export class PrometheusMetricsImplement implements IMetrics {
  private readonly logger = new Logger(PrometheusMetricsImplement.name);
  private readonly registry = new Registry();

  private readonly httpDuration: Histogram<'method' | 'route' | 'status'>;
  private readonly appointments: Counter<'service_type'>;
  private readonly conflicts: Counter<'reason'>;
  private readonly availabilityDuration: Histogram<string>;
  private readonly utilisation: Gauge<'dealership'>;

  private utilisationComputedAt = 0;

  constructor(@Inject(POSTGRES_PROVIDER.DB) private readonly db: Kysely<DB>) {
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
      const result = await sql<UtilisationRow>`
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
      `.execute(this.db);

      this.utilisation.reset();
      for (const row of result.rows) {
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
