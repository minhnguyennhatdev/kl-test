import { Inject, Injectable } from '@nestjs/common';
import { type Kysely, type Transaction, sql } from 'kysely';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { PG_ERROR } from '@commons/constants/index.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { POSTGRES_PROVIDER } from '@databases/postgres/postgres.providers.js';
import type { DB } from '@databases/postgres/schema.js';
import {
  type AppointmentView,
  type AppointmentViewSource,
  toAppointmentView,
} from '@modules/scheduling/dtos/appointment.dto.js';
import type {
  BookingContext,
  CandidatePools,
  CreateAppointmentInput,
  CreateAppointmentOutcome,
  FindCandidatesInput,
  IAppointmentRepository,
} from '@modules/scheduling/scheduling.interface.js';

type Executor = Kysely<DB> | Transaction<DB>;

interface CandidateRow {
  id: string;
  load_count: number;
  available: boolean;
}

function pgErrorOf(error: unknown): { code?: string; constraint?: string } {
  return (error ?? {}) as { code?: string; constraint?: string };
}

@Injectable()
export class AppointmentRepositoryImplement implements IAppointmentRepository {
  constructor(@Inject(POSTGRES_PROVIDER.DB) private readonly db: Kysely<DB>) {}

  async loadContext(input: {
    dealershipId: string;
    vin: string;
    serviceTypeCode: string;
  }): Promise<BookingContext> {
    const dealership = await this.db
      .selectFrom('dealership')
      .select(['id', 'timezone', 'turnaround_buffer_minutes'])
      .where('id', '=', input.dealershipId)
      .executeTakeFirst();

    if (!dealership) {
      throw new DomainError(DOMAIN_ERROR.DEALERSHIP_NOT_FOUND, 'Unknown dealership', {
        dealershipId: input.dealershipId,
      });
    }

    const [weekly, exceptions, serviceType, vehicle] = await Promise.all([
      this.db
        .selectFrom('opening_hours')
        .select(['weekday', 'opens', 'closes'])
        .where('dealership_id', '=', input.dealershipId)
        .execute(),
      this.db
        .selectFrom('opening_exception')
        .select(['on_date', 'is_closed', 'opens', 'closes'])
        .where('dealership_id', '=', input.dealershipId)
        .execute(),
      this.db
        .selectFrom('service_type')
        .select([
          'id',
          'code',
          'name',
          'duration_minutes',
          'required_skills',
          'required_capabilities',
        ])
        .where('dealership_id', '=', input.dealershipId)
        .where('code', '=', input.serviceTypeCode)
        .executeTakeFirst(),
      this.db
        .selectFrom('vehicle')
        .innerJoin('customer', 'customer.id', 'vehicle.customer_id')
        .select([
          'vehicle.id as vehicle_id',
          'vehicle.vin',
          'vehicle.make',
          'vehicle.model',
          'customer.id as customer_id',
          'customer.full_name as customer_name',
          'customer.dealership_id as customer_dealership_id',
        ])
        .where('vehicle.vin', '=', input.vin)
        .executeTakeFirst(),
    ]);

    if (!serviceType) {
      throw new DomainError(
        DOMAIN_ERROR.SERVICE_NOT_OFFERED,
        `This dealership does not offer ${input.serviceTypeCode}`,
        { serviceTypeCode: input.serviceTypeCode, dealershipId: input.dealershipId },
      );
    }

    // E1. An unknown VIN and a VIN belonging to another dealership's customer are
    // the same answer to the caller: not a vehicle you can book here.
    if (!vehicle || vehicle.customer_dealership_id !== input.dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.VEHICLE_NOT_FOUND,
        'No vehicle with that VIN is registered to a customer of this dealership',
        { vin: input.vin, dealershipId: input.dealershipId },
      );
    }

    return {
      dealership: {
        id: dealership.id,
        timezone: dealership.timezone,
        turnaroundBufferMinutes: dealership.turnaround_buffer_minutes,
      },
      schedule: {
        timezone: dealership.timezone,
        weekly: weekly.map((row) => ({
          weekday: row.weekday,
          opens: row.opens,
          closes: row.closes,
        })),
        exceptions: exceptions.map((row) => ({
          date:
            row.on_date instanceof Date
              ? row.on_date.toISOString().slice(0, 10)
              : String(row.on_date),
          isClosed: row.is_closed,
          opens: row.opens,
          closes: row.closes,
        })),
      },
      serviceType: {
        id: serviceType.id,
        code: serviceType.code,
        name: serviceType.name,
        durationMinutes: serviceType.duration_minutes,
        requiredSkills: serviceType.required_skills,
        requiredCapabilities: serviceType.required_capabilities,
      },
      vehicle: {
        id: vehicle.vehicle_id,
        vin: vehicle.vin,
        make: vehicle.make,
        model: vehicle.model,
      },
      customer: {
        id: vehicle.customer_id,
        fullName: vehicle.customer_name,
        dealershipId: vehicle.customer_dealership_id,
      },
    };
  }

  /**
   * One query per resource type. Each row says how busy the resource already is
   * that day — the levelling signal the assignment strategy sorts on — and whether
   * it is free for this particular slot.
   */
  async findCandidates(input: FindCandidatesInput): Promise<CandidatePools> {
    const technicians = await sql<CandidateRow>`
      SELECT t.id,
             (SELECT count(*)::int FROM appointment la
                WHERE la.technician_id = t.id
                  AND la.status <> 'CANCELLED'
                  AND la.slot && ${input.dayRange}::tstzrange) AS load_count,
             (EXISTS (SELECT 1 FROM technician_shift s
                        WHERE s.technician_id = t.id
                          AND s.slot @> ${input.blockingRange}::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM resource_blackout bl
                                WHERE bl.technician_id = t.id
                                  AND bl.slot && ${input.blockingRange}::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM appointment a
                                WHERE a.technician_id = t.id
                                  AND a.status <> 'CANCELLED'
                                  AND a.slot && ${input.blockingRange}::tstzrange)
             ) AS available
      FROM technician t
      WHERE t.dealership_id = ${input.dealershipId}
        AND t.skills @> ${input.requiredSkills}::text[]
    `.execute(this.db);

    const bays = await sql<CandidateRow>`
      SELECT b.id,
             (SELECT count(*)::int FROM appointment la
                WHERE la.service_bay_id = b.id
                  AND la.status <> 'CANCELLED'
                  AND la.slot && ${input.dayRange}::tstzrange) AS load_count,
             (NOT EXISTS (SELECT 1 FROM resource_blackout bl
                            WHERE bl.service_bay_id = b.id
                              AND bl.slot && ${input.blockingRange}::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM appointment a
                                WHERE a.service_bay_id = b.id
                                  AND a.status <> 'CANCELLED'
                                  AND a.slot && ${input.blockingRange}::tstzrange)
             ) AS available
      FROM service_bay b
      WHERE b.dealership_id = ${input.dealershipId}
        AND b.capabilities @> ${input.requiredCapabilities}::text[]
    `.execute(this.db);

    return {
      technicians: {
        pool: technicians.rows.length,
        available: technicians.rows
          .filter((row) => row.available)
          .map((row) => ({ id: row.id, loadCount: row.load_count })),
      },
      bays: {
        pool: bays.rows.length,
        available: bays.rows
          .filter((row) => row.available)
          .map((row) => ({ id: row.id, loadCount: row.load_count })),
      },
    };
  }

  /**
   * The write path, in one transaction.
   *
   * The idempotency key is claimed first, inside the same transaction as the
   * booking, so a rolled-back booking also releases its key — and a concurrent
   * duplicate blocks on the unique index until the first request commits, then
   * replays its stored response instead of booking a second time.
   */
  async createAppointment(input: CreateAppointmentInput): Promise<CreateAppointmentOutcome> {
    return this.db.transaction().execute(async (trx) => {
      const claimed = await trx
        .insertInto('idempotency_key')
        .values({ key: input.idempotencyKey, request_fingerprint: input.requestFingerprint })
        .onConflict((oc) => oc.column('key').doNothing())
        .returning('key')
        .executeTakeFirst();

      if (!claimed) {
        return this.replay(trx, input);
      }

      const appointmentId = await this.insertFirstFreePair(trx, input);
      if (!appointmentId) {
        return { kind: 'exhausted' };
      }

      await trx
        .insertInto('appointment_event')
        .values({
          appointment_id: appointmentId,
          event_type: 'APPOINTMENT_CONFIRMED',
          payload: { idempotencyKey: input.idempotencyKey },
          actor: 'service-advisor',
        })
        .execute();

      // Written in the same transaction as the booking, so an event can never be
      // published for an appointment that rolled back. The relay is out of scope.
      await trx
        .insertInto('outbox')
        .values({
          topic: 'appointment.confirmed',
          payload: {
            appointmentId,
            dealershipId: input.dealershipId,
            vehicleId: input.vehicleId,
            serviceStartsAt: input.serviceStartsAt.toISOString(),
            serviceEndsAt: input.serviceEndsAt.toISOString(),
          },
        })
        .execute();

      const appointment = await this.viewById(trx, input.dealershipId, appointmentId);
      if (!appointment) {
        throw new Error(`Appointment ${appointmentId} vanished inside its own transaction`);
      }

      await trx
        .updateTable('idempotency_key')
        .set({
          state: 'COMPLETED',
          response_status: 201,
          response_body: appointment,
          appointment_id: appointmentId,
          completed_at: new Date(),
        })
        .where('key', '=', input.idempotencyKey)
        .execute();

      return { kind: 'created', appointment };
    });
  }

  async findView(dealershipId: string, appointmentId: string): Promise<AppointmentView | undefined> {
    return this.viewById(this.db, dealershipId, appointmentId);
  }

  private async replay(
    trx: Transaction<DB>,
    input: CreateAppointmentInput,
  ): Promise<CreateAppointmentOutcome> {
    const existing = await trx
      .selectFrom('idempotency_key')
      .selectAll()
      .where('key', '=', input.idempotencyKey)
      .executeTakeFirstOrThrow();

    if (existing.request_fingerprint !== input.requestFingerprint) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENCY_KEY_REUSED,
        'This Idempotency-Key was already used for a different request',
        { idempotencyKey: input.idempotencyKey },
      );
    }

    if (existing.state !== 'COMPLETED' || !existing.response_body) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENT_REQUEST_IN_FLIGHT,
        'The original request for this Idempotency-Key has not finished',
        { idempotencyKey: input.idempotencyKey },
      );
    }

    return { kind: 'replayed', body: existing.response_body as AppointmentView };
  }

  /**
   * Candidates were filtered against committed appointments, so a conflict here
   * means someone else booked the same pair in the meantime. Each attempt sits in
   * its own SAVEPOINT: in Postgres a constraint violation aborts the whole
   * transaction, and without the savepoint the next attempt dies with 25P02.
   */
  private async insertFirstFreePair(
    trx: Transaction<DB>,
    input: CreateAppointmentInput,
  ): Promise<string | undefined> {
    for (const pair of input.pairs) {
      await sql`SAVEPOINT candidate_attempt`.execute(trx);
      try {
        const inserted = await trx
          .insertInto('appointment')
          .values({
            dealership_id: input.dealershipId,
            customer_id: input.customerId,
            vehicle_id: input.vehicleId,
            service_type_id: input.serviceTypeId,
            technician_id: pair.technicianId,
            service_bay_id: pair.serviceBayId,
            service_starts_at: input.serviceStartsAt,
            service_ends_at: input.serviceEndsAt,
            slot: input.blockingRange,
            notes: input.notes ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        await sql`RELEASE SAVEPOINT candidate_attempt`.execute(trx);
        return inserted.id;
      } catch (error) {
        await sql`ROLLBACK TO SAVEPOINT candidate_attempt`.execute(trx);
        const pgError = pgErrorOf(error);

        if (pgError.code !== PG_ERROR.EXCLUSION_VIOLATION) {
          throw error;
        }

        // E3. The vehicle clashes whichever technician and bay are tried, so
        // there is nothing to retry — answer immediately.
        if (pgError.constraint === 'appointment_vehicle_no_overlap') {
          throw new DomainError(
            DOMAIN_ERROR.VEHICLE_ALREADY_BOOKED,
            'This vehicle already has an appointment that overlaps the requested time',
            { vehicleId: input.vehicleId },
          );
        }
      }
    }
    return undefined;
  }

  private async viewById(
    executor: Executor,
    dealershipId: string,
    appointmentId: string,
  ): Promise<AppointmentView | undefined> {
    const result = await sql<AppointmentViewSource>`
      SELECT a.id,
             a.dealership_id,
             a.status,
             c.id   AS customer_id,
             c.full_name AS customer_name,
             v.id   AS vehicle_id,
             v.vin, v.make, v.model,
             st.code AS service_type_code,
             st.name AS service_type_name,
             st.duration_minutes,
             t.id   AS technician_id,
             t.full_name AS technician_name,
             b.id   AS service_bay_id,
             b.name AS service_bay_name,
             a.service_starts_at,
             a.service_ends_at,
             upper(a.slot) AS resources_held_until,
             a.created_at
      FROM appointment a
      JOIN customer c      ON c.id  = a.customer_id
      JOIN vehicle v       ON v.id  = a.vehicle_id
      JOIN service_type st ON st.id = a.service_type_id
      JOIN technician t    ON t.id  = a.technician_id
      JOIN service_bay b   ON b.id  = a.service_bay_id
      WHERE a.id = ${appointmentId}::uuid
        AND a.dealership_id = ${dealershipId}::uuid
    `.execute(executor);

    const row = result.rows[0];
    return row ? toAppointmentView(row) : undefined;
  }
}
