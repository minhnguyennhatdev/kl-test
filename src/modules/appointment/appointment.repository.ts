import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  DataSource,
  EntityManager,
  EntityTarget,
  ObjectLiteral,
  SelectQueryBuilder,
} from 'typeorm';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { PG_ERROR } from '@commons/constants/index.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { config } from '@configs/configuration.js';
import {
  AppointmentEntity,
  AppointmentEventEntity,
  CustomerEntity,
  IdempotencyKeyEntity,
  OutboxEntity,
  ResourceBlackoutEntity,
  ServiceBayEntity,
  ServiceTypeEntity,
  TechnicianEntity,
  TechnicianShiftEntity,
  VehicleEntity,
} from '@databases/postgres/entities.js';
import type { CandidatePair } from '@modules/appointment/domain/assignment-strategy.js';
import {
  type AppointmentView,
  type AppointmentViewSource,
  toAppointmentView,
} from '@modules/appointment/dtos/appointment.dto.js';
import type { ListAppointmentsDto } from '@modules/appointment/dtos/list-appointments.dto.js';
import type {
  AppointmentRecord,
  CandidatePools,
  CreateAppointmentInput,
  CreateAppointmentOutcome,
  FindCandidatesInput,
  LoadedAppointment,
  RescheduleAppointmentInput,
  RescheduleAppointmentOutcome,
  VehicleOwner,
} from '@modules/appointment/appointment.types.js';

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

/** What a technician or a bay is, as far as candidate selection cares. */
interface ResourceKind {
  entity: EntityTarget<ObjectLiteral>;
  /** The appointment and blackout column that points at this resource. */
  heldBy: 'technicianId' | 'serviceBayId';
  /** The array column matched against the service type's requirements. */
  offers: 'skills' | 'capabilities';
  /** Technicians must also be on shift; bays are always there. */
  needsShift: boolean;
}

const TECHNICIANS: ResourceKind = {
  entity: TechnicianEntity,
  heldBy: 'technicianId',
  offers: 'skills',
  needsShift: true,
};

const BAYS: ResourceKind = {
  entity: ServiceBayEntity,
  heldBy: 'serviceBayId',
  offers: 'capabilities',
  needsShift: false,
};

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

/**
 * Every read and write goes through TypeORM: the entity manager for plain
 * inserts and updates, the query builder for anything with a join, a subquery or
 * a filter. Range and array operators (`&&`, `@>`, `upper()`) have no TypeORM
 * operator, so they are written as expressions inside `where` and `select`, with
 * named parameters like every other condition. Each candidate attempt is a
 * nested `transaction()`, which TypeORM runs as a SAVEPOINT.
 *
 * The one statement left raw is `SET LOCAL lock_timeout`, which TypeORM has no
 * API for.
 */
@Injectable()
export class AppointmentRepository {
  private readonly logger = new Logger(AppointmentRepository.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * E1. An unknown VIN and a VIN belonging to another dealership's customer are
   * the same answer to the caller: not a vehicle you can book here. Both come
   * back as `undefined`, so neither leaks which one it was.
   */
  async loadVehicleOwner(input: {
    dealershipId: string;
    vin: string;
  }): Promise<VehicleOwner | undefined> {
    const vehicle = await this.dataSource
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
      .getRawOne<VehicleRow>();

    if (!vehicle || vehicle.customer_dealership_id !== input.dealershipId) return undefined;

    return {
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
  ): Promise<LoadedAppointment | undefined> {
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
      serviceType: {
        id: row.service_type_id,
        code: row.service_type_code,
        name: row.service_type_name,
        durationMinutes: row.duration_minutes,
        requiredSkills: row.required_skills,
        requiredCapabilities: row.required_capabilities,
      },
    };
  }

  /**
   * One query per resource type. Each row says how busy the resource already is
   * that day — the levelling signal the assignment strategy sorts on — and whether
   * it is free for this particular slot.
   */
  async findCandidates(input: FindCandidatesInput): Promise<CandidatePools> {
    const technicians = await this.candidatesOf(TECHNICIANS, input.requiredSkills, input);
    const bays = await this.candidatesOf(BAYS, input.requiredCapabilities, input);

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
   * Every resource of one kind that meets the requirements, with two answers
   * each: how many live appointments it has that day, and whether it is free for
   * the blocking range (on shift if it needs one, no blackout, no appointment).
   */
  private async candidatesOf(
    kind: ResourceKind,
    required: readonly string[],
    input: FindCandidatesInput,
  ): Promise<CandidateRow[]> {
    const query = this.dataSource.createQueryBuilder(kind.entity, 'r');

    // `excluded` is the appointment being rescheduled, so it can't block its own move.
    const liveAppointments = (alias: string, range: 'day' | 'blocking') =>
      query
        .subQuery()
        .from(AppointmentEntity, alias)
        .where(`${alias}.${kind.heldBy} = r.id`)
        .andWhere(`${alias}.status <> 'CANCELLED'`)
        .andWhere(`${alias}.id IS DISTINCT FROM CAST(:excluded AS uuid)`)
        .andWhere(`${alias}.slot && CAST(:${range} AS tstzrange)`);

    const loadCount = liveAppointments('la', 'day').select('count(*)::int').getQuery();

    const free = [
      `NOT EXISTS ${query
        .subQuery()
        .select('1')
        .from(ResourceBlackoutEntity, 'bl')
        .where(`bl.${kind.heldBy} = r.id`)
        .andWhere('bl.slot && CAST(:blocking AS tstzrange)')
        .getQuery()}`,
      `NOT EXISTS ${liveAppointments('a', 'blocking').select('1').getQuery()}`,
    ];
    if (kind.needsShift) {
      free.unshift(
        `EXISTS ${query
          .subQuery()
          .select('1')
          .from(TechnicianShiftEntity, 's')
          .where('s.technicianId = r.id')
          .andWhere('s.slot @> CAST(:blocking AS tstzrange)')
          .getQuery()}`,
      );
    }

    return query
      .select('r.id', 'id')
      .addSelect(loadCount, 'load_count')
      .addSelect(`(${free.join(' AND ')})`, 'available')
      .where('r.dealershipId = :dealershipId')
      .andWhere(`r.${kind.offers} @> CAST(:required AS text[])`)
      .setParameters({
        excluded: input.excludeAppointmentId ?? null,
        day: input.dayRange,
        blocking: input.blockingRange,
        dealershipId: input.dealershipId,
        required,
      })
      .getRawMany<CandidateRow>();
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
    const existing = await this.dataSource.getRepository(IdempotencyKeyEntity).findOne({
      select: { requestFingerprint: true, state: true, responseBody: true },
      where: { key: idempotencyKey },
    });

    if (!existing) return undefined;
    assertSameRequest(existing.requestFingerprint, requestFingerprint, idempotencyKey);
    if (existing.state !== 'COMPLETED' || !existing.responseBody) return undefined;

    return existing.responseBody as AppointmentView;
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

        // `orIgnore()` is a bare ON CONFLICT DO NOTHING. That only ever means
        // "this key is taken", because `key` is the table's one unique
        // constraint; a second unique index there would need a named target.
        const claimed = await trx
          .createQueryBuilder()
          .insert()
          .into(IdempotencyKeyEntity)
          .values({ key: input.idempotencyKey, requestFingerprint: input.requestFingerprint })
          .orIgnore()
          .returning('key')
          .updateEntity(false)
          .execute();

        if ((claimed.raw as unknown[]).length === 0) {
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

  async listViews(
    dealershipId: string,
    filter: ListAppointmentsDto,
  ): Promise<{ appointments: AppointmentView[]; total: number }> {
    // Built once and cloned for both statements: a count that could drift from
    // the rows it describes is worse than no count at all.
    const matching = this.joinedAppointments(this.dataSource.manager).where(
      'a.dealershipId = :dealershipId',
      { dealershipId },
    );
    if (filter.from) matching.andWhere('a.serviceStartsAt >= :from', { from: filter.from });
    if (filter.to) matching.andWhere('a.serviceStartsAt < :to', { to: filter.to });
    if (filter.status) matching.andWhere('a.status = :status', { status: filter.status });
    if (filter.technicianId) {
      matching.andWhere('a.technicianId = :technicianId', { technicianId: filter.technicianId });
    }
    if (filter.vin) matching.andWhere('v.vin = :vin', { vin: filter.vin });

    const [rows, total] = await Promise.all([
      selectingView(matching.clone())
        .orderBy('a.serviceStartsAt')
        .addOrderBy('a.id')
        .offset(filter.offset)
        .limit(filter.limit)
        .getRawMany<AppointmentViewSource>(),
      matching.clone().getCount(),
    ]);

    return { appointments: rows.map(toAppointmentView), total };
  }

  private async replay(
    trx: EntityManager,
    input: CreateAppointmentInput,
  ): Promise<CreateAppointmentOutcome> {
    const existing = await trx.findOneByOrFail(IdempotencyKeyEntity, {
      key: input.idempotencyKey,
    });

    assertSameRequest(existing.requestFingerprint, input.requestFingerprint, input.idempotencyKey);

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
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (attempt, pair) => {
      const inserted = await attempt.insert(AppointmentEntity, {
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
    return this.attemptPairs(trx, input.pairs, input.vehicleId, async (attempt, pair) => {
      const updated = await attempt.update(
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

  /**
   * Tries each candidate pair in a nested transaction, which TypeORM runs as a
   * SAVEPOINT, and returns the first that lands. Candidates were filtered against
   * committed appointments, so a conflict here means someone else booked the same
   * pair in the meantime. In Postgres a constraint violation aborts the whole
   * transaction; rolling back to the savepoint is what lets the next pair be
   * tried instead of failing with 25P02.
   */
  private async attemptPairs(
    trx: EntityManager,
    pairs: readonly CandidatePair[],
    vehicleId: string,
    write: (attempt: EntityManager, pair: CandidatePair) => Promise<string>,
  ): Promise<string | undefined> {
    for (const pair of pairs) {
      try {
        return await trx.transaction((attempt) => write(attempt, pair));
      } catch (error) {
        const pgError = pgErrorOf(error);

        // Anything else — a deadlock above all — is not about this pair. It is
        // rethrown so the whole transaction rolls back and, for a deadlock, is
        // retried from the start.
        if (!pgError.code || !PAIR_FAILURES.has(pgError.code)) {
          throw error;
        }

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
    const row = await selectingView(this.joinedAppointments(executor))
      .where('a.id = :appointmentId', { appointmentId })
      .andWhere('a.dealershipId = :dealershipId', { dealershipId })
      .getRawOne<AppointmentViewSource>();

    return row ? toAppointmentView(row) : undefined;
  }

  /** The read model's joins, shared by the single-appointment and list queries. */
  private joinedAppointments(executor: EntityManager): SelectQueryBuilder<AppointmentEntity> {
    return executor
      .createQueryBuilder(AppointmentEntity, 'a')
      .innerJoin(CustomerEntity, 'c', 'c.id = a.customerId')
      .innerJoin(VehicleEntity, 'v', 'v.id = a.vehicleId')
      .innerJoin(ServiceTypeEntity, 'st', 'st.id = a.serviceTypeId')
      .innerJoin(TechnicianEntity, 't', 't.id = a.technicianId')
      .innerJoin(ServiceBayEntity, 'b', 'b.id = a.serviceBayId');
  }
}

/** The columns of `AppointmentViewSource`, selected over `joinedAppointments`. */
function selectingView(
  query: SelectQueryBuilder<AppointmentEntity>,
): SelectQueryBuilder<AppointmentEntity> {
  return query
    .select('a.id', 'id')
    .addSelect('a.dealershipId', 'dealership_id')
    .addSelect('a.status', 'status')
    .addSelect('c.id', 'customer_id')
    .addSelect('c.fullName', 'customer_name')
    .addSelect('v.id', 'vehicle_id')
    .addSelect('v.vin', 'vin')
    .addSelect('v.make', 'make')
    .addSelect('v.model', 'model')
    .addSelect('st.code', 'service_type_code')
    .addSelect('st.name', 'service_type_name')
    .addSelect('st.durationMinutes', 'duration_minutes')
    .addSelect('t.id', 'technician_id')
    .addSelect('t.fullName', 'technician_name')
    .addSelect('b.id', 'service_bay_id')
    .addSelect('b.name', 'service_bay_name')
    .addSelect('a.serviceStartsAt', 'service_starts_at')
    .addSelect('a.serviceEndsAt', 'service_ends_at')
    .addSelect('upper(a.slot)', 'resources_held_until')
    .addSelect('a.createdAt', 'created_at');
}
