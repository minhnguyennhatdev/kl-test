import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { PG_ERROR } from '@commons/constants/index.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { config } from '@configs/configuration.js';
import {
  AppointmentEntity,
  AppointmentEventEntity,
  CustomerEntity,
  DealershipEntity,
  IdempotencyKeyEntity,
  OpeningExceptionEntity,
  OpeningHoursEntity,
  OutboxEntity,
  ServiceTypeEntity,
  VehicleEntity,
} from '@databases/postgres/entities.js';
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

interface CandidateRow {
  id: string;
  load_count: number;
  available: boolean;
}

interface VehicleRow {
  vehicle_id: string;
  vin: string;
  make: string;
  model: string;
  customer_id: string;
  customer_name: string;
  customer_dealership_id: string;
}

interface AppointmentRow {
  id: string;
  dealership_id: string;
  status: AppointmentRecord['status'];
  customer_id: string;
  vehicle_id: string;
  service_type_id: string;
  technician_id: string;
  service_bay_id: string;
  service_starts_at: Date;
  service_ends_at: Date;
  service_type_code: string;
  service_type_name: string;
  duration_minutes: number;
  required_skills: string[];
  required_capabilities: string[];
}

/** The read model, shared by the single-appointment and list queries. */
const APPOINTMENT_VIEW = `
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
`;

/**
 * TypeORM wraps the driver's error in a `QueryFailedError` and copies its fields
 * across; `driverError` is read first so the SQLSTATE survives either way.
 */
function pgErrorOf(error: unknown): { code?: string; constraint?: string } {
  const outer = (error ?? {}) as { code?: string; constraint?: string; driverError?: unknown };
  const inner = (outer.driverError ?? {}) as { code?: string; constraint?: string };
  return { code: inner.code ?? outer.code, constraint: inner.constraint ?? outer.constraint };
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
 * Plain lookups go through entity repositories and the query builder. Anything
 * that touches a `tstzrange` — overlap, containment, `upper()` — is raw SQL with
 * bind parameters, because TypeORM has no model for range operators, and the
 * savepoint loop is raw SQL on the transaction's own connection.
 */
@Injectable()
export class AppointmentRepositoryImplement implements IAppointmentRepository {
  private readonly logger = new Logger(AppointmentRepositoryImplement.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async loadServiceContext(input: {
    dealershipId: string;
    serviceTypeCode: string;
  }): Promise<ServiceContext> {
    const dealership = await this.loadDealership(input.dealershipId);

    const serviceType = await this.dataSource.getRepository(ServiceTypeEntity).findOne({
      where: { dealershipId: input.dealershipId, code: input.serviceTypeCode },
    });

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
        durationMinutes: serviceType.durationMinutes,
        requiredSkills: serviceType.requiredSkills,
        requiredCapabilities: serviceType.requiredCapabilities,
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
      this.dataSource
        .createQueryBuilder(VehicleEntity, 'v')
        .innerJoin(CustomerEntity, 'c', 'c.id = v.customerId')
        .select('v.id', 'vehicle_id')
        .addSelect('v.vin', 'vin')
        .addSelect('v.make', 'make')
        .addSelect('v.model', 'model')
        .addSelect('c.id', 'customer_id')
        .addSelect('c.fullName', 'customer_name')
        .addSelect('c.dealershipId', 'customer_dealership_id')
        .where('v.vin = :vin', { vin: input.vin })
        .getRawOne<VehicleRow>(),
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
    const row = await this.dataSource
      .createQueryBuilder(AppointmentEntity, 'a')
      .innerJoin(ServiceTypeEntity, 'st', 'st.id = a.serviceTypeId')
      .select('a.id', 'id')
      .addSelect('a.dealershipId', 'dealership_id')
      .addSelect('a.status', 'status')
      .addSelect('a.customerId', 'customer_id')
      .addSelect('a.vehicleId', 'vehicle_id')
      .addSelect('a.serviceTypeId', 'service_type_id')
      .addSelect('a.technicianId', 'technician_id')
      .addSelect('a.serviceBayId', 'service_bay_id')
      .addSelect('a.serviceStartsAt', 'service_starts_at')
      .addSelect('a.serviceEndsAt', 'service_ends_at')
      .addSelect('st.code', 'service_type_code')
      .addSelect('st.name', 'service_type_name')
      .addSelect('st.durationMinutes', 'duration_minutes')
      .addSelect('st.requiredSkills', 'required_skills')
      .addSelect('st.requiredCapabilities', 'required_capabilities')
      .where('a.id = :appointmentId', { appointmentId })
      .andWhere('a.dealershipId = :dealershipId', { dealershipId })
      .getRawOne<AppointmentRow>();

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
   *
   * Parameters: $1 the appointment being moved (or null), $2 the day, $3 the
   * blocking range, $4 the dealership, $5 the required skills or capabilities.
   */
  async findCandidates(input: FindCandidatesInput): Promise<CandidatePools> {
    // An appointment being rescheduled must not block its own move.
    const excluded = input.excludeAppointmentId ?? null;

    const technicians = await this.dataSource.query<CandidateRow[]>(
      `
      SELECT t.id,
             (SELECT count(*)::int FROM appointment la
                WHERE la.technician_id = t.id
                  AND la.status <> 'CANCELLED'
                  AND la.id IS DISTINCT FROM $1::uuid
                  AND la.slot && $2::tstzrange) AS load_count,
             (EXISTS (SELECT 1 FROM technician_shift s
                        WHERE s.technician_id = t.id
                          AND s.slot @> $3::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM resource_blackout bl
                                WHERE bl.technician_id = t.id
                                  AND bl.slot && $3::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM appointment a
                                WHERE a.technician_id = t.id
                                  AND a.status <> 'CANCELLED'
                                  AND a.id IS DISTINCT FROM $1::uuid
                                  AND a.slot && $3::tstzrange)
             ) AS available
      FROM technician t
      WHERE t.dealership_id = $4
        AND t.skills @> $5::text[]
      `,
      [excluded, input.dayRange, input.blockingRange, input.dealershipId, input.requiredSkills],
    );

    const bays = await this.dataSource.query<CandidateRow[]>(
      `
      SELECT b.id,
             (SELECT count(*)::int FROM appointment la
                WHERE la.service_bay_id = b.id
                  AND la.status <> 'CANCELLED'
                  AND la.id IS DISTINCT FROM $1::uuid
                  AND la.slot && $2::tstzrange) AS load_count,
             (NOT EXISTS (SELECT 1 FROM resource_blackout bl
                            WHERE bl.service_bay_id = b.id
                              AND bl.slot && $3::tstzrange)
              AND NOT EXISTS (SELECT 1 FROM appointment a
                                WHERE a.service_bay_id = b.id
                                  AND a.status <> 'CANCELLED'
                                  AND a.id IS DISTINCT FROM $1::uuid
                                  AND a.slot && $3::tstzrange)
             ) AS available
      FROM service_bay b
      WHERE b.dealership_id = $4
        AND b.capabilities @> $5::text[]
      `,
      [
        excluded,
        input.dayRange,
        input.blockingRange,
        input.dealershipId,
        input.requiredCapabilities,
      ],
    );

    return {
      technicians: {
        pool: technicians.length,
        available: technicians
          .filter((row) => row.available)
          .map((row) => ({ id: row.id, loadCount: row.load_count })),
      },
      bays: {
        pool: bays.length,
        available: bays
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
      this.dataSource.transaction(async (trx) => {
        await this.boundLockWait(trx);

        // Raw SQL on purpose: the claim names its conflict target. The query
        // builder's `orIgnore()` emits a bare ON CONFLICT DO NOTHING, which would
        // also swallow any other unique violation.
        const claimed = await trx.query<{ key: string }[]>(
          `INSERT INTO idempotency_key (key, request_fingerprint)
           VALUES ($1, $2)
           ON CONFLICT (key) DO NOTHING
           RETURNING key`,
          [input.idempotencyKey, input.requestFingerprint],
        );

        if (claimed.length === 0) {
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

        await trx.update(
          IdempotencyKeyEntity,
          { key: input.idempotencyKey },
          {
            state: 'COMPLETED',
            responseStatus: 201,
            responseBody: appointment,
            appointmentId,
            completedAt: new Date(),
          },
        );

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
      this.dataSource.transaction(async (trx) => {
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
  private async boundLockWait(trx: EntityManager): Promise<void> {
    // SET takes no bind parameters; the value is a validated integer from config.
    await trx.query(`SET LOCAL lock_timeout = ${Math.trunc(config.BOOKING.LOCK_TIMEOUT_MS)}`);
  }

  async cancel(input: {
    appointmentId: string;
    dealershipId: string;
    reason?: string;
  }): Promise<AppointmentView> {
    return this.dataSource.transaction(async (trx) => {
      const updated = await trx.update(
        AppointmentEntity,
        { id: input.appointmentId, dealershipId: input.dealershipId },
        { status: 'CANCELLED' },
      );

      if (!updated.affected) {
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
    return this.viewById(this.dataSource.manager, dealershipId, appointmentId);
  }

  async listViews(dealershipId: string, filter: ListAppointmentsDto): Promise<AppointmentView[]> {
    const from = filter.from ?? null;
    const to = filter.to ?? null;
    const status = filter.status ?? null;
    const technicianId = filter.technicianId ?? null;
    const vin = filter.vin ?? null;

    const rows = await this.dataSource.query<AppointmentViewSource[]>(
      `${APPOINTMENT_VIEW}
      WHERE a.dealership_id = $1::uuid
        AND ($2::timestamptz IS NULL OR a.service_starts_at >= $2::timestamptz)
        AND ($3::timestamptz IS NULL OR a.service_starts_at < $3::timestamptz)
        AND ($4::text IS NULL OR a.status::text = $4::text)
        AND ($5::uuid IS NULL OR a.technician_id = $5::uuid)
        AND ($6::text IS NULL OR v.vin = $6::text)
      ORDER BY a.service_starts_at, a.id
      LIMIT $7`,
      [dealershipId, from, to, status, technicianId, vin, filter.limit],
    );

    return rows.map(toAppointmentView);
  }

  private async loadDealership(
    dealershipId: string,
  ): Promise<Pick<ServiceContext, 'dealership' | 'schedule'>> {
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

  private async replay(
    trx: EntityManager,
    input: CreateAppointmentInput,
  ): Promise<CreateAppointmentOutcome> {
    const existing = await trx.findOneByOrFail(IdempotencyKeyEntity, {
      key: input.idempotencyKey,
    });

    if (existing.requestFingerprint !== input.requestFingerprint) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENCY_KEY_REUSED,
        'This Idempotency-Key was already used for a different request',
        { idempotencyKey: input.idempotencyKey },
      );
    }

    if (existing.state !== 'COMPLETED' || !existing.responseBody) {
      throw new DomainError(
        DOMAIN_ERROR.IDEMPOTENT_REQUEST_IN_FLIGHT,
        'The original request for this Idempotency-Key has not finished',
        { idempotencyKey: input.idempotencyKey },
      );
    }

    return {
      kind: 'replayed',
      body: existing.responseBody as AppointmentView,
    };
  }

  /**
   * Candidates were filtered against committed appointments, so a conflict here
   * means someone else booked the same pair in the meantime. Each attempt sits in
   * its own SAVEPOINT: in Postgres a constraint violation aborts the whole
   * transaction, and without the savepoint the next attempt dies with 25P02.
   */
  private async insertFirstFreePair(
    trx: EntityManager,
    input: CreateAppointmentInput,
  ): Promise<string | undefined> {
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (pair) => {
      const inserted = await trx.insert(AppointmentEntity, {
        dealershipId: input.dealershipId,
        customerId: input.customerId,
        vehicleId: input.vehicleId,
        serviceTypeId: input.serviceTypeId,
        technicianId: pair.technicianId,
        serviceBayId: pair.serviceBayId,
        serviceStartsAt: input.serviceStartsAt,
        serviceEndsAt: input.serviceEndsAt,
        slot: input.blockingRange,
        notes: input.notes ?? null,
      });
      const id = (inserted.identifiers[0] as { id?: string } | undefined)?.id;
      if (!id) throw new Error('Appointment insert returned no id');
      return id;
    });
  }

  private async updateFirstFreePair(
    trx: EntityManager,
    input: RescheduleAppointmentInput,
  ): Promise<string | undefined> {
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (pair) => {
      const updated = await trx.update(
        AppointmentEntity,
        { id: input.appointmentId, dealershipId: input.dealershipId },
        {
          technicianId: pair.technicianId,
          serviceBayId: pair.serviceBayId,
          serviceStartsAt: input.serviceStartsAt,
          serviceEndsAt: input.serviceEndsAt,
          slot: input.blockingRange,
          ...(input.notes === undefined ? {} : { notes: input.notes }),
        },
      );
      if (!updated.affected) {
        throw new Error(`Appointment ${input.appointmentId} vanished while being moved`);
      }
      return input.appointmentId;
    });
  }

  /** Tries each candidate pair in its own savepoint, returning the first that lands. */
  private async attemptPairs(
    trx: EntityManager,
    pairs: readonly CandidatePair[],
    vehicleId: string,
    write: (pair: CandidatePair) => Promise<string>,
  ): Promise<string | undefined> {
    for (const pair of pairs) {
      await trx.query('SAVEPOINT candidate_attempt');
      try {
        const id = await write(pair);
        await trx.query('RELEASE SAVEPOINT candidate_attempt');
        return id;
      } catch (error) {
        const pgError = pgErrorOf(error);

        // Anything else — a deadlock above all — has already killed the whole
        // transaction, so there is no savepoint left to roll back to and
        // attempting one would replace the real error with a confusing 25P02.
        if (!pgError.code || !PAIR_FAILURES.has(pgError.code)) {
          throw error;
        }

        await trx.query('ROLLBACK TO SAVEPOINT candidate_attempt');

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
    trx: EntityManager,
    input: {
      appointmentId: string;
      eventType: string;
      payload: Record<string, unknown>;
      topic: string;
      message: Record<string, unknown>;
    },
  ): Promise<void> {
    await trx.insert(AppointmentEventEntity, {
      appointmentId: input.appointmentId,
      eventType: input.eventType,
      payload: input.payload,
      actor: 'service-advisor',
    });

    await trx.insert(OutboxEntity, { topic: input.topic, payload: input.message });
  }

  private async viewById(
    executor: EntityManager,
    dealershipId: string,
    appointmentId: string,
  ): Promise<AppointmentView | undefined> {
    const rows = await executor.query<AppointmentViewSource[]>(
      `${APPOINTMENT_VIEW}
      WHERE a.id = $1::uuid
        AND a.dealership_id = $2::uuid`,
      [appointmentId, dealershipId],
    );

    const row = rows[0];
    return row ? toAppointmentView(row) : undefined;
  }
}
