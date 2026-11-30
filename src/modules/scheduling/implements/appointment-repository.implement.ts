import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Kysely, type Transaction, sql } from 'kysely';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { PG_ERROR } from '@commons/constants/index.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { config } from '@configs/configuration.js';
import { POSTGRES_PROVIDER } from '@databases/postgres/postgres.providers.js';
import type { DB } from '@databases/postgres/schema.js';
import type { CandidatePair } from '@modules/scheduling/domain/assignment-strategy.js';
import {
  type AppointmentView,
  type AppointmentViewSource,
  toAppointmentView,
} from '@modules/scheduling/dtos/appointment.dto.js';
import type { ListAppointmentsDto } from '@modules/scheduling/dtos/list-appointments.dto.js';
import type {
  AppointmentRecord,
  BookingContext,
  CandidatePools,
  CreateAppointmentInput,
  CreateAppointmentOutcome,
  FindCandidatesInput,
  IAppointmentRepository,
  RescheduleAppointmentInput,
  RescheduleAppointmentOutcome,
  ServiceContext,
} from '@modules/scheduling/scheduling.interface.js';

type Executor = Kysely<DB> | Transaction<DB>;

interface CandidateRow {
  id: string;
  load_count: number;
  available: boolean;
}

/** The read model, shared by the single-appointment and list queries. */
const APPOINTMENT_SOURCE = sql`
  FROM appointment a
  JOIN customer c      ON c.id  = a.customer_id
  JOIN vehicle v       ON v.id  = a.vehicle_id
  JOIN service_type st ON st.id = a.service_type_id
  JOIN technician t    ON t.id  = a.technician_id
  JOIN service_bay b   ON b.id  = a.service_bay_id
`;

const APPOINTMENT_VIEW = sql`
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
  ${APPOINTMENT_SOURCE}
`;

function pgErrorOf(error: unknown): { code?: string; constraint?: string } {
  return (error ?? {}) as { code?: string; constraint?: string };
}

/**
 * A deadlock is a lost race with extra steps: Postgres picked this transaction
 * as the victim and undid all of it, so there is nothing to repair and the work
 * can simply be done again. Bounded, because a run of deadlocks means the slot
 * is genuinely contended and the caller deserves an answer rather than a stall.
 */
const DEADLOCK_RETRIES = 3;

/**
 * Failures inside a candidate attempt that mean "this pair, not this booking".
 * Both leave the transaction recoverable from its savepoint, so the next
 * technician and bay can be tried.
 */
const PAIR_FAILURES: ReadonlySet<string> = new Set([
  PG_ERROR.EXCLUSION_VIOLATION,
  PG_ERROR.LOCK_NOT_AVAILABLE,
]);

/**
 * Running out of candidate pairs is an answer, not a failure — but it has to
 * leave the transaction rolled back, because the idempotency key was claimed
 * inside it. Returning the answer normally commits the claim, and the caller's
 * own legitimate retry is then refused for ever as already in flight.
 */
class CandidatesExhausted extends Error {}

/**
 * Replaying a key that was first used for something else would hide a client
 * bug rather than protect against one.
 */
function assertSameRequest(stored: string, incoming: string, idempotencyKey: string): void {
  if (stored === incoming) return;
  throw new DomainError(
    DOMAIN_ERROR.IDEMPOTENCY_KEY_REUSED,
    'This Idempotency-Key was already used for a different request',
    { idempotencyKey },
  );
}

@Injectable()
export class AppointmentRepositoryImplement implements IAppointmentRepository {
  private readonly logger = new Logger(AppointmentRepositoryImplement.name);

  constructor(@Inject(POSTGRES_PROVIDER.DB) private readonly db: Kysely<DB>) {}

  async loadServiceContext(input: {
    dealershipId: string;
    serviceTypeCode: string;
  }): Promise<ServiceContext> {
    const dealership = await this.loadDealership(input.dealershipId);

    const serviceType = await this.db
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
      .executeTakeFirst();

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
      ...dealership,
      serviceType: {
        id: serviceType.id,
        code: serviceType.code,
        name: serviceType.name,
        durationMinutes: serviceType.duration_minutes,
        requiredSkills: serviceType.required_skills,
        requiredCapabilities: serviceType.required_capabilities,
      },
    };
  }

  async loadContext(input: {
    dealershipId: string;
    vin: string;
    serviceTypeCode: string;
  }): Promise<BookingContext> {
    const [context, vehicle] = await Promise.all([
      this.loadServiceContext(input),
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
      ...context,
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

  async loadAppointment(
    dealershipId: string,
    appointmentId: string,
  ): Promise<{ record: AppointmentRecord; context: ServiceContext } | undefined> {
    const row = await this.db
      .selectFrom('appointment as a')
      .innerJoin('service_type as st', 'st.id', 'a.service_type_id')
      .select([
        'a.id',
        'a.dealership_id',
        'a.status',
        'a.customer_id',
        'a.vehicle_id',
        'a.service_type_id',
        'a.technician_id',
        'a.service_bay_id',
        'a.service_starts_at',
        'a.service_ends_at',
        'st.code as service_type_code',
        'st.name as service_type_name',
        'st.duration_minutes',
        'st.required_skills',
        'st.required_capabilities',
      ])
      .where('a.id', '=', appointmentId)
      .where('a.dealership_id', '=', dealershipId)
      .executeTakeFirst();

    if (!row) return undefined;

    const dealership = await this.loadDealership(dealershipId);

    return {
      record: {
        id: row.id,
        dealershipId: row.dealership_id,
        status: row.status,
        customerId: row.customer_id,
        vehicleId: row.vehicle_id,
        serviceTypeId: row.service_type_id,
        technicianId: row.technician_id,
        serviceBayId: row.service_bay_id,
        serviceStartsAt: new Date(row.service_starts_at),
        serviceEndsAt: new Date(row.service_ends_at),
      },
      context: {
        ...dealership,
        serviceType: {
          id: row.service_type_id,
          code: row.service_type_code,
          name: row.service_type_name,
          durationMinutes: row.duration_minutes,
          requiredSkills: row.required_skills,
          requiredCapabilities: row.required_capabilities,
        },
      },
    };
  }

  /**
   * One query per resource type. Each row says how busy the resource already is
   * that day — the levelling signal the assignment strategy sorts on — and whether
   * it is free for this particular slot.
   */
  async findCandidates(input: FindCandidatesInput): Promise<CandidatePools> {
    // An appointment being rescheduled must not block its own move.
    const excluded = input.excludeAppointmentId ?? null;

    const technicians = await sql<CandidateRow>`
      SELECT t.id,
             (SELECT count(*)::int FROM appointment la
                WHERE la.technician_id = t.id
                  AND la.status <> 'CANCELLED'
                  AND la.id IS DISTINCT FROM ${excluded}::uuid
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
                                  AND a.id IS DISTINCT FROM ${excluded}::uuid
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
                  AND la.id IS DISTINCT FROM ${excluded}::uuid
                  AND la.slot && ${input.dayRange}::tstzrange) AS load_count,
             (NOT EXISTS (SELECT 1 FROM resource_blackout bl
                            WHERE bl.service_bay_id = b.id
                              AND bl.slot && ${input.blockingRange}::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM appointment a
                                WHERE a.service_bay_id = b.id
                                  AND a.status <> 'CANCELLED'
                                  AND a.id IS DISTINCT FROM ${excluded}::uuid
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
   * A claim that has not committed is invisible here, so an in-flight key reads
   * as absent and is left to `createAppointment`, which blocks on it rather than
   * guessing. Only a finished booking is answered from this far out.
   */
  async findCompletedBooking(
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<AppointmentView | undefined> {
    const existing = await this.db
      .selectFrom('idempotency_key')
      .select(['request_fingerprint', 'state', 'response_body'])
      .where('key', '=', idempotencyKey)
      .executeTakeFirst();

    if (!existing) return undefined;
    assertSameRequest(existing.request_fingerprint, requestFingerprint, idempotencyKey);
    if (existing.state !== 'COMPLETED' || !existing.response_body) return undefined;

    return existing.response_body as AppointmentView;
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
    try {
      return await this.createAppointmentOnce(input);
    } catch (error) {
      if (error instanceof CandidatesExhausted) return { kind: 'exhausted' };
      throw error;
    }
  }

  private async createAppointmentOnce(
    input: CreateAppointmentInput,
  ): Promise<CreateAppointmentOutcome> {
    const outcome = await this.retryingLostRaces(() =>
      this.db.transaction().execute(async (trx) => {
        await this.boundLockWait(trx);

        const claimed = await trx
          .insertInto('idempotency_key')
          .values({
            key: input.idempotencyKey,
            request_fingerprint: input.requestFingerprint,
          })
          .onConflict((oc) => oc.column('key').doNothing())
          .returning('key')
          .executeTakeFirst();

        if (!claimed) {
          return this.replay(trx, input);
        }

        const appointmentId = await this.insertFirstFreePair(trx, input);
        if (!appointmentId) throw new CandidatesExhausted();

        await this.recordEvent(trx, {
          appointmentId,
          eventType: 'APPOINTMENT_CONFIRMED',
          payload: { idempotencyKey: input.idempotencyKey },
          topic: 'appointment.confirmed',
          message: {
            appointmentId,
            dealershipId: input.dealershipId,
            vehicleId: input.vehicleId,
            serviceStartsAt: input.serviceStartsAt.toISOString(),
            serviceEndsAt: input.serviceEndsAt.toISOString(),
          },
        });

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

        return {
          kind: 'created',
          appointment,
        } satisfies CreateAppointmentOutcome;
      }),
    );

    return outcome ?? { kind: 'exhausted' };
  }

  /**
   * A move is an UPDATE, not a delete and re-insert: the appointment keeps its
   * id, its audit trail and its customer-facing reference.
   *
   * Postgres checks an exclusion constraint against *other* rows, so an
   * appointment never collides with the slot it is vacating — 09:00→09:30 on the
   * same technician is legal, while the same move onto a colleague's booking is
   * still 23P01. Verified against a real PostgreSQL rather than assumed; the
   * savepoint is here for the same reason as in the insert path.
   */
  async reschedule(input: RescheduleAppointmentInput): Promise<RescheduleAppointmentOutcome> {
    try {
      return await this.rescheduleOnce(input);
    } catch (error) {
      if (error instanceof CandidatesExhausted) return { kind: 'exhausted' };
      throw error;
    }
  }

  private async rescheduleOnce(
    input: RescheduleAppointmentInput,
  ): Promise<RescheduleAppointmentOutcome> {
    const outcome = await this.retryingLostRaces(() =>
      this.db.transaction().execute(async (trx) => {
        await this.boundLockWait(trx);

        const moved = await this.updateFirstFreePair(trx, input);
        if (!moved) throw new CandidatesExhausted();

        await this.recordEvent(trx, {
          appointmentId: input.appointmentId,
          eventType: 'APPOINTMENT_RESCHEDULED',
          payload: {
            from: input.movedFrom.serviceStartsAt.toISOString(),
            to: input.serviceStartsAt.toISOString(),
          },
          topic: 'appointment.rescheduled',
          message: {
            appointmentId: input.appointmentId,
            dealershipId: input.dealershipId,
            vehicleId: input.vehicleId,
            serviceStartsAt: input.serviceStartsAt.toISOString(),
            serviceEndsAt: input.serviceEndsAt.toISOString(),
            previousServiceStartsAt: input.movedFrom.serviceStartsAt.toISOString(),
          },
        });

        const appointment = await this.viewById(trx, input.dealershipId, input.appointmentId);
        if (!appointment) {
          throw new Error(`Appointment ${input.appointmentId} vanished inside its own transaction`);
        }
        return {
          kind: 'rescheduled',
          appointment,
        } satisfies RescheduleAppointmentOutcome;
      }),
    );

    return outcome ?? { kind: 'exhausted' };
  }

  /**
   * Both ways a write can lose a race to the database itself rather than to a
   * committed row. `undefined` means "give up and answer that the slot is gone".
   */
  private async retryingLostRaces<T>(work: () => Promise<T>): Promise<T | undefined> {
    for (let attempt = 0; attempt <= DEADLOCK_RETRIES; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        const code = pgErrorOf(error).code;

        // The statement budget went entirely on waiting for a contended slot.
        // That is a lost race, not a fault; retrying would only spend more of
        // someone else's budget on the same queue.
        if (code === PG_ERROR.QUERY_CANCELED) {
          this.logger.warn('Timed out waiting for a contended slot');
          return undefined;
        }

        if (code !== PG_ERROR.DEADLOCK_DETECTED) throw error;
        this.logger.warn(`Deadlocked while writing an appointment; attempt ${attempt + 1}`);
        // A little jitter, so the transactions that just deadlocked do not line
        // up and do it again.
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 25));
      }
    }
    return undefined;
  }

  /**
   * Waiting is the wrong instinct here. An insert that blocks on another
   * booking's uncommitted row is queuing for one technician while four others
   * may be free, and without a bound it spends the whole statement timeout doing
   * it — which is how a contended slot turned into a 500 rather than a 409.
   * A short lock timeout turns that wait into `55P03`, which the candidate loop
   * reads as "try the next pair".
   */
  private async boundLockWait(trx: Transaction<DB>): Promise<void> {
    await sql`SET LOCAL lock_timeout = ${sql.lit(config.BOOKING.LOCK_TIMEOUT_MS)}`.execute(trx);
  }

  async cancel(input: {
    appointmentId: string;
    dealershipId: string;
    reason?: string;
  }): Promise<AppointmentView> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('appointment')
        .set({ status: 'CANCELLED' })
        .where('id', '=', input.appointmentId)
        .where('dealership_id', '=', input.dealershipId)
        .returning('id')
        .executeTakeFirst();

      if (!updated) {
        throw new DomainError(DOMAIN_ERROR.APPOINTMENT_NOT_FOUND, 'No such appointment', {
          appointmentId: input.appointmentId,
        });
      }

      await this.recordEvent(trx, {
        appointmentId: input.appointmentId,
        eventType: 'APPOINTMENT_CANCELLED',
        payload: { reason: input.reason ?? null },
        topic: 'appointment.cancelled',
        message: {
          appointmentId: input.appointmentId,
          dealershipId: input.dealershipId,
          reason: input.reason ?? null,
        },
      });

      const appointment = await this.viewById(trx, input.dealershipId, input.appointmentId);
      if (!appointment) {
        throw new Error(`Appointment ${input.appointmentId} vanished inside its own transaction`);
      }
      return appointment;
    });
  }

  async findView(
    dealershipId: string,
    appointmentId: string,
  ): Promise<AppointmentView | undefined> {
    return this.viewById(this.db, dealershipId, appointmentId);
  }

  async listViews(
    dealershipId: string,
    filter: ListAppointmentsDto,
  ): Promise<{ appointments: AppointmentView[]; total: number }> {
    const from = filter.from ?? null;
    const to = filter.to ?? null;
    const status = filter.status ?? null;
    const technicianId = filter.technicianId ?? null;
    const vin = filter.vin ?? null;

    // Built once and used by both statements: a count that could drift from the
    // rows it describes is worse than no count at all.
    const matching = sql`
      WHERE a.dealership_id = ${dealershipId}::uuid
        AND (${from}::timestamptz IS NULL OR a.service_starts_at >= ${from}::timestamptz)
        AND (${to}::timestamptz IS NULL OR a.service_starts_at < ${to}::timestamptz)
        AND (${status}::text IS NULL OR a.status::text = ${status}::text)
        AND (${technicianId}::uuid IS NULL OR a.technician_id = ${technicianId}::uuid)
        AND (${vin}::text IS NULL OR v.vin = ${vin}::text)
    `;

    const [page, counted] = await Promise.all([
      sql<AppointmentViewSource>`
        ${APPOINTMENT_VIEW}
        ${matching}
        ORDER BY a.service_starts_at, a.id
        LIMIT ${filter.limit} OFFSET ${filter.offset}
      `.execute(this.db),
      sql<{ total: number }>`
        SELECT count(*)::int AS total
        ${APPOINTMENT_SOURCE}
        ${matching}
      `.execute(this.db),
    ]);

    return {
      appointments: page.rows.map(toAppointmentView),
      total: counted.rows[0]?.total ?? 0,
    };
  }

  private async loadDealership(
    dealershipId: string,
  ): Promise<Pick<ServiceContext, 'dealership' | 'schedule'>> {
    const dealership = await this.db
      .selectFrom('dealership')
      .select(['id', 'timezone', 'turnaround_buffer_minutes'])
      .where('id', '=', dealershipId)
      .executeTakeFirst();

    if (!dealership) {
      throw new DomainError(DOMAIN_ERROR.DEALERSHIP_NOT_FOUND, 'Unknown dealership', {
        dealershipId,
      });
    }

    const [weekly, exceptions] = await Promise.all([
      this.db
        .selectFrom('opening_hours')
        .select(['weekday', 'opens', 'closes'])
        .where('dealership_id', '=', dealershipId)
        .execute(),
      this.db
        .selectFrom('opening_exception')
        .select(['on_date', 'is_closed', 'opens', 'closes'])
        .where('dealership_id', '=', dealershipId)
        .execute(),
    ]);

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
    };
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

    assertSameRequest(
      existing.request_fingerprint,
      input.requestFingerprint,
      input.idempotencyKey,
    );

    if (existing.state !== 'COMPLETED' || !existing.response_body) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENT_REQUEST_IN_FLIGHT,
        'The original request for this Idempotency-Key has not finished',
        { idempotencyKey: input.idempotencyKey },
      );
    }

    return {
      kind: 'replayed',
      body: existing.response_body as AppointmentView,
    };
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
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (pair) => {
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
      return inserted.id;
    });
  }

  private async updateFirstFreePair(
    trx: Transaction<DB>,
    input: RescheduleAppointmentInput,
  ): Promise<string | undefined> {
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (pair) => {
      const updated = await trx
        .updateTable('appointment')
        .set({
          technician_id: pair.technicianId,
          service_bay_id: pair.serviceBayId,
          service_starts_at: input.serviceStartsAt,
          service_ends_at: input.serviceEndsAt,
          slot: input.blockingRange,
          ...(input.notes === undefined ? {} : { notes: input.notes }),
        })
        .where('id', '=', input.appointmentId)
        .where('dealership_id', '=', input.dealershipId)
        .returning('id')
        .executeTakeFirstOrThrow();
      return updated.id;
    });
  }

  /** Tries each candidate pair in its own savepoint, returning the first that lands. */
  private async attemptPairs(
    trx: Transaction<DB>,
    pairs: readonly CandidatePair[],
    vehicleId: string,
    write: (pair: CandidatePair) => Promise<string>,
  ): Promise<string | undefined> {
    for (const pair of pairs) {
      await sql`SAVEPOINT candidate_attempt`.execute(trx);
      try {
        const id = await write(pair);
        await sql`RELEASE SAVEPOINT candidate_attempt`.execute(trx);
        return id;
      } catch (error) {
        const pgError = pgErrorOf(error);

        // Anything else — a deadlock above all — has already killed the whole
        // transaction, so there is no savepoint left to roll back to and
        // attempting one would replace the real error with a confusing 25P02.
        if (!pgError.code || !PAIR_FAILURES.has(pgError.code)) {
          throw error;
        }

        await sql`ROLLBACK TO SAVEPOINT candidate_attempt`.execute(trx);

        // E3. The vehicle clashes whichever technician and bay are tried, so
        // there is nothing to retry — answer immediately.
        if (pgError.constraint === 'appointment_vehicle_no_overlap') {
          throw new DomainError(
            DOMAIN_ERROR.VEHICLE_ALREADY_BOOKED,
            'This vehicle already has an appointment that overlaps the requested time',
            { vehicleId },
          );
        }
      }
    }
    return undefined;
  }

  /**
   * Audit row and outbox message, written in the same transaction as the change
   * they describe, so an event can never be published for work that rolled back.
   * The relay is out of scope.
   */
  private async recordEvent(
    trx: Transaction<DB>,
    input: {
      appointmentId: string;
      eventType: string;
      payload: Record<string, unknown>;
      topic: string;
      message: Record<string, unknown>;
    },
  ): Promise<void> {
    await trx
      .insertInto('appointment_event')
      .values({
        appointment_id: input.appointmentId,
        event_type: input.eventType,
        payload: input.payload,
        actor: 'service-advisor',
      })
      .execute();

    await trx.insertInto('outbox').values({ topic: input.topic, payload: input.message }).execute();
  }

  private async viewById(
    executor: Executor,
    dealershipId: string,
    appointmentId: string,
  ): Promise<AppointmentView | undefined> {
    const result = await sql<AppointmentViewSource>`
      ${APPOINTMENT_VIEW}
      WHERE a.id = ${appointmentId}::uuid
        AND a.dealership_id = ${dealershipId}::uuid
    `.execute(executor);

    const row = result.rows[0];
    return row ? toAppointmentView(row) : undefined;
  }
}
