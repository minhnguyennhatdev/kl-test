# System design: Unified Service Scheduler

This document describes **this repository**: the NestJS service that books
dealership service appointments. It covers the brief's six requirements in this
order:

| # | Required | Section |
|---|---|---|
| 1 | An architecture diagram | [§1](#1-architecture) |
| 2 | Each component's role | [§2](#2-components-module-by-module) |
| 3 | The data flow | [§3](#3-data-flow) |
| 4 | The technologies chosen, and why | [§4](#4-technologies) |
| 5 | The observability strategy | [§5](#5-observability) |
| 6 | How GenAI was used in the design phase | [§6](#6-how-genai-was-used-in-the-design-phase) |

Related documents:

- The assumptions the design rests on: [`build-plan.md` §1](build-plan.md#1-assumption-register).
- What the users need: [`user-stories.md`](user-stories.md).
- Why each decision went the way it did: the [ADRs](adr/).
- How to run it: [`README.md`](../README.md).

Two ideas shape everything below:

- **The booking invariant lives in the schema.** Three GiST `EXCLUDE`
  constraints make a double-booked technician, bay or vehicle impossible to
  store ([ADR 0002](adr/0002-exclusion-constraints.md)). The application picks
  good candidates; the database refuses bad ones.
- **Reads are advisory, writes are authoritative**
  ([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). That split is
  also the module boundary: `availability` is the read side and `appointment` is
  the write side.

---

## 1. Architecture

### 1.1 Layers inside the service

```
                          HTTP request
                               │
 ┌─────────────────────────────▼──────────────────────────────────────────────┐
 │ main.ts → configs/app.config.ts                                            │
 │   correlationMiddleware → /api/v1 prefix → HttpMetricsInterceptor          │
 │   → StandardSchemaValidationPipe (Zod) → controller ─ ─ ─► DomainExceptionFilter
 └─────────────────────────────┬──────────────────────────────────────────────┘
                               │
 ┌──────────── modules/ (features) ───────────────────────────────────────────┐
 │                                                                            │
 │  reference          availability ◄──────── imports ──────── appointment    │
 │  ─────────          ────────────                            ───────────    │
 │  controller         controller                              controller     │
 │  service            AvailabilityService  ◄────────────────  BookingService │
 │  repository         AvailabilityRepository                  AppointmentRepository
 │                     domain/ (pure)                          domain/ (pure) │
 │                       availability, opening-hours             booking-policy,
 │                                                               status, assignment,
 │  health                                                       qualification│
 │  ──────  /healthz, /readyz                                                 │
 └─────────────────────────────┬──────────────────────────────────────────────┘
                               │ uses
 ┌──────────── commons/ (cross-cutting, global) ─────────────────────────────┐
 │  time/ (pure: TimeSlot, zone)   ClockService   MetricsService   SystemLogger
 │  correlation context   DomainError + error catalogue   OpenAPI + harness  │
 └─────────────────────────────┬──────────────────────────────────────────────┘
                               │
 ┌──────────── databases/postgres ────────────────────────────────────────────┐
 │  one TypeORM DataSource · entities · migrator · half-open range helper     │
 └─────────────────────────────┬──────────────────────────────────────────────┘
                               ▼
 ┌────────────────────────────────────────────────────────────────────────────┐
 │  PostgreSQL 16 — schema = migrations/*.sql (forward-only, hand-written)    │
 │  appointment: 3 × EXCLUDE USING gist (technician | bay | vehicle, slot &&) │
 └────────────────────────────────────────────────────────────────────────────┘

 Outside the request path:  cli/migrate · cli/seed · cli/openapi · scripts/race.ts
```

### 1.2 Module dependencies

```
AppModule
 ├── RootModules (global)   ConfigModule · PostgresModule · LoggerModule
 │                          MetricsModule · OpenApiModule · ClockModule
 └── FeatureModules         AppointmentModule ──imports──► AvailabilityModule
                            ReferenceModule
                            HealthModule
```

Three rules keep this graph healthy:

1. **Feature modules never import each other, except `appointment → availability`.**
   Nothing in `availability` imports from `appointment`.
2. **Infrastructure modules are global**, so a feature module lists only its own
   providers.
3. **The `domain/` folders and `commons/time` are pure.** They contain no Nest
   decorators, no I/O and no clock reads, and they import only from
   `@commons/exceptions`, `@commons/time` and another `domain/`. That is what lets
   159 unit tests run in about a second with no Docker.

Services are plain `@Injectable()` classes, injected by class, with no interface
tokens ([ADR 0001](adr/0001-layering.md)).

---

## 2. Components, module by module

### 2.1 Bootstrap and configuration (`main.ts`, `configs/`)

| File | Role |
|---|---|
| `main.ts` | Creates the app on `NodeAdapter`, installs `SystemLogger` as the Nest logger, calls `appConfig(app)`, and listens on `PORT`. Nothing else happens here. |
| `configs/app.config.ts` | Everything global: the correlation middleware, the `/api/v1` prefix (with health, metrics, OpenAPI and harness left outside it), the Zod validation pipe, the problem+json filter, and shutdown hooks, so a rolling deploy drains in-flight bookings. |
| `configs/configuration.ts` | Reads the environment once, validates it with Zod, and exports a frozen `config`. A bad variable crashes startup with a precise message instead of failing mid-booking. All tuning settings are listed in [§3.6](#36-settings-that-change-the-flow). |
| `configs/route.config.ts` | `ROUTER`, every path in one place. Controllers never carry a path string. |
| `configs/root.config.ts` | `RootModules`, the global infrastructure modules `AppModule` imports. |
| `app.module.ts` | Reads as a manifest: `RootModules` plus `FeatureModules`. |

### 2.2 Cross-cutting code (`commons/`)

| Component | Role |
|---|---|
| `constants/exception.ts` | The error catalogue. Each `DOMAIN_ERROR` code is the problem+json `type` a client branches on, and `DOMAIN_ERROR_STATUS` maps it to HTTP. Domain errors are 4xx only. The split that matters: **422 means never, 409 means not then.** |
| `constants/index.ts` | Time constants, ISO weekdays, and the SQLSTATEs the repositories react to: `23P01`, `55P03`, `40P01`, `57014`. |
| `exceptions/domain.exception.ts` | `DomainError(code, message, detail)`, the only error the domain and services throw on purpose. |
| `filters/domain-exception.filter.ts` | Turns any failure into RFC 9457 problem+json with `type`, `status`, `detail`, extra fields such as `alternatives`, and the `correlationId`. Anything unexpected becomes a 500 and is logged with its stack. |
| `interceptors/http-metrics.interceptor.ts` | Times every request into `http_request_duration_seconds{method,route,status}`, labelled by route *pattern*, never by id. Registered as `APP_INTERCEPTOR` by `MetricsModule`. |
| `modules/correlation/` | Middleware plus an `AsyncLocalStorage` context holding `correlationId` and `dealershipId` for the life of a request. |
| `modules/logger/` | `SystemLogger`: Pino JSON to stdout. Every line gets the correlation context through a `mixin`, and customer personal data and credential headers are redacted at the root. Pretty-printed in development. |
| `modules/metrics/` | `MetricsService` (the Prometheus registry and the business metrics) and `MetricsController` (`GET /metrics`). See [§5](#5-observability). |
| `modules/clock/` | `ClockService.now()`, the only way code reads the time. Tests swap in `FixedClock`. |
| `modules/openapi/` | `GET /openapi.json`, generated from the same Zod schemas that validate requests, and `GET /harness`, a one-file demo client served same-origin. |
| `time/` (pure) | `TimeSlot`: half-open `[start, end)` interval algebra (overlap, adjacency, containment, extending by a buffer). `zone`: the only place wall-clock time meets absolute time, through the dealership's IANA zone with Luxon. |

### 2.3 Database layer (`databases/postgres/`, `migrations/`)

| Component | Role |
|---|---|
| `data-source.ts` | One definition of the connection, shared by Nest, the CLIs and the integration tests. Sets pool size, `application_name` and `statement_timeout`. `synchronize` is **off for good**: TypeORM-generated DDL would drop the exclusion constraints. |
| `entities.ts` | TypeORM entities for plain lookups and writes. Range and array predicates (`&&`, `@>`) are written as raw, parameterised SQL, because TypeORM has no model for them. |
| `migrator.ts` | Applies `migrations/*.sql` in order and records them. `pendingMigrations()` feeds `/readyz`. |
| `range.ts` | `halfOpenRange(start, end)`, which builds the `[start,end)` literal. It throws if the range is empty. |
| `postgres.module.ts` | `TypeOrmModule.forRoot`: registers the global `DataSource` and destroys it on shutdown. |

| Migration | What it creates |
|---|---|
| `0001` | `btree_gist`, so a uuid and a range can share one exclusion constraint; the status enum |
| `0002` | `dealership`, `opening_hours`, `opening_exception`, `service_type`, `service_bay`, `technician`, `technician_shift` (non-overlapping), `resource_blackout` |
| `0003` | `customer`, `vehicle` (VIN globally unique) |
| `0004` | `appointment` with its three exclusion constraints, and `appointment_event` |
| `0005` | `idempotency_key`, `outbox` |
| `0006` | `appointment.updated_at` |

The core of `0004`:

```sql
slot tstzrange NOT NULL,                                 -- service range + turnaround buffer
CHECK (lower_inc(slot) AND NOT upper_inc(slot)),          -- half-open, enforced
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED'),
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED'),
EXCLUDE USING gist (vehicle_id     WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

The constraints have these consequences:

- **The turnaround buffer** is part of `slot`, so the same constraint enforces it.
- **Cancelling frees the slot** because of the `WHERE` predicate. There is no
  separate code path for it.
- **`NO_SHOW` deliberately keeps its slot.**
- **Skills and capabilities** are `text[]` with GIN indexes, and qualification is
  set containment (`@>`).

### 2.4 `modules/reference`: the catalogue a booking is assembled from

| Part | Role |
|---|---|
| `ReferenceController` | `GET /api/v1/reference`, with optional `search` and `limit`. |
| `ReferenceService.load` | With no `x-dealership-id` header, returns the dealerships the caller could claim. This is how a client gets started. With one, returns that dealership, its service types and its vehicles. An unknown dealership is a `404`. |
| `ReferenceRepository` | Four TypeORM reads. `search` narrows vehicles only, because vehicles are the one list too long for a dropdown. |

The scope comes from the header alone, with no path parameter, so this route
cannot read another dealership. Nothing here is a booking decision, so nothing
here can go stale.

### 2.5 `modules/availability`: the advisory read side

Exports only `AvailabilityService`.

| Part | Role |
|---|---|
| `AvailabilityController` | `GET /api/v1/dealerships/:dealershipId/availability?serviceTypeCode&from&to&granularityMinutes` |
| `AvailabilityService.search` | Checks the scope (`403`), loads the service context, bounds the window (end after start, at most 14 days, clipped to the booking horizon), computes the free starts, and records `availability_search_duration_seconds`. |
| `AvailabilityService.nearest` | The nearest starts with capacity around a desired time, from one day before to `AVAILABILITY_ALTERNATIVE_HORIZON_DAYS` after. Used to enrich a 409. |
| `AvailabilityService.serviceContext` / `dealershipCalendar` | The module's API for the appointment module: dealership time zone, turnaround buffer, opening hours, and the service type's duration and requirements. |
| `AvailabilityRepository.loadServiceContext` | Dealership, weekly opening hours, dated exceptions and service type. Raises `404 dealership-not-found` or `422 service-not-offered`. |
| `AvailabilityRepository.loadCalendars` | **Five queries, whatever the window's size**: qualified technician ids, capable bay ids, and the shifts, live appointments and blackouts that touch the window. The window is padded by duration plus buffer, so a booking that starts just outside it is still seen. |
| `domain/opening-hours.ts` | Weekly windows, lunch splits and dated closures, resolved to instants for a local date. A job must fit inside **one** window. |
| `domain/availability.ts` | `computeAvailability`: for each local date, each opening window and each step, skip starts before `now + lead time` or that would overrun the window. Then count technicians (on shift, not booked, not blacked out) and bays free for the *blocking* range. Keep the start if both counts are above zero; `capacity = min(technicians, bays)`. `nearestSlots` ranks starts by distance from the desired time. |
| `dtos/availability.dto.ts` | Zod query and response schemas, plus `toSlotView`. |
| `availability.types.ts` | `ServiceContext`, `DealershipCalendar`, query and calendar shapes. |

### 2.6 `modules/appointment`: the authoritative write side

Imports `AvailabilityModule`.

| Part | Role |
|---|---|
| `AppointmentController` | `POST /appointments` (requires `Idempotency-Key`), `GET /appointments`, `GET /appointments/:id`, `PATCH /appointments/:id` (reschedule), `POST /appointments/:id/cancellation`. It reads headers, turns the DTO into a command and picks `201` or `200`. It decides nothing. |
| `BookingService.book` | Scope check, then the service context and the vehicle owner loaded in parallel, then a bounded loop: `planSlot` followed by `createAppointment`. Re-plans when every candidate pair was lost, and answers `409 slot-unavailable` after `BOOKING_PLAN_ATTEMPTS`. Details in [§3.2](#32-booking-post-appointments). |
| `BookingService.planSlot` | Shared by booking and rescheduling. Runs the domain policy checks, builds the service and blocking ranges, calls `findCandidates`, separates "never" from "not then", ranks the candidates and caps the pairs. |
| `BookingService.recordingRefusals` | Wraps every refusal. Counts `booking_conflicts_total{reason}`, and for not-then refusals attaches `alternatives` from `AvailabilityService.nearest`. If that lookup fails, the original error is kept. |
| `BookingService.reschedule` / `cancel` / `findById` / `list` | The lifecycle operations ([§3.4](#34-reschedule-and-cancel)). |
| `AppointmentRepository.loadVehicleOwner` | Vehicle plus customer, for this dealership only. An unknown VIN and another dealership's car both come back as "not found". |
| `AppointmentRepository.findCandidates` | Two queries. Each returns every technician (or bay) with the required skills (or capabilities), whether it is free for the blocking range (shift covers it, no blackout, no live appointment), and how many appointments it has that day. |
| `AppointmentRepository.createAppointment` | The write transaction: idempotency claim, one savepoint per candidate pair, event and outbox rows, stored response. Retries a deadlock. Details in [§3.3](#33-the-write-transaction). |
| `AppointmentRepository.reschedule` / `cancel` | The same savepoint loop as an `UPDATE` of the same row, and a status change, each with its event and outbox rows. |
| `AppointmentRepository.findView` / `listViews` | Reads, filtered by time window, status, technician and VIN, always scoped to the dealership. |
| `domain/booking-policy.ts` | Lead time, horizon, past start, single calendar day, shift coverage, and the service range to blocking range conversion. |
| `domain/appointment-status.ts` | The status machine: `CONFIRMED → IN_PROGRESS → COMPLETED`; `CONFIRMED` or `IN_PROGRESS → CANCELLED`; `CONFIRMED → NO_SHOW → IN_PROGRESS`, for a customer who arrives late. `COMPLETED` and `CANCELLED` are terminal. `holdsResources()` mirrors the constraint predicate. |
| `domain/assignment-strategy.ts` | `orderCandidates`: least-loaded first, with a preferred technician moved to the front only if eligible. `candidatePairs`: walks technician × bay *diagonally*, so the first `min(T, B)` attempts use every technician and every bay once. |
| `domain/qualification.ts` | Set containment of skills and capabilities, reporting what is missing. |
| `dtos/` | Zod schemas for book, reschedule, cancel and list, plus `AppointmentView`. The OpenAPI document is generated from these. |

### 2.7 `modules/health`

| Route | Checks | Why |
|---|---|---|
| `GET /healthz` | Nothing | Liveness. Restarting the container cannot fix PostgreSQL. |
| `GET /readyz` | `SELECT version()` and **no pending migrations** | A replica whose schema is behind must not take bookings. The app never migrates itself, so this answer is meaningful. |

### 2.8 Command-line tools and scripts

| Tool | Role |
|---|---|
| `cli/migrate` | Applies pending migrations. Run once, before the API starts (the `migrate` service in compose). |
| `cli/seed` | One dealership with fixed ids, 4 bays (one with an EV charger, one with an alignment rig), 5 technicians with mixed skills, customers and vehicles. Shifts are materialised for the next 60 days, from local wall-clock times. |
| `cli/openapi` | Regenerates `docs/api/openapi.json`. A unit test fails if the committed file has drifted. |
| `scripts/race.ts` | Fires *N* simultaneous bookings at one slot over HTTP and checks: winners equal the advertised capacity, nothing is double-booked, and every loser was told why. |

---

## 3. Data flow

### 3.1 Every request

```
request
  │ correlationMiddleware      x-correlation-id (or a new UUID) + x-dealership-id
  │                            → AsyncLocalStorage; id echoed in the response header
  │ global prefix              /api/v1, except health, metrics, openapi, harness
  │ HttpMetricsInterceptor     starts the timer
  │ ValidationPipe (Zod)       @Body / @Query / @Param → 400 listing every problem
  │ controller                 DTO → command (ISO strings → Date, headers → scope, key)
  │ service → repository       view, or DomainError(code)
  ▼
response, or DomainExceptionFilter → problem+json { type, status, detail, …, correlationId }
```

**Authentication** is the `x-dealership-id` header, a stub for the scope a real
identity provider would supply (ASM-13). Each service compares it with the
dealership the request targets and answers `403 dealership-scope-violation` on
a mismatch. Reads by id are scoped in SQL, so another dealership's appointment
reads as a `404`.

| Route | Path through the code |
|---|---|
| `GET /reference` | `ReferenceController` → `ReferenceService.load` → `ReferenceRepository` |
| `GET /dealerships/:id/availability` | `AvailabilityController` → `AvailabilityService.search` → `AvailabilityRepository.loadServiceContext`, `loadCalendars` → `computeAvailability` |
| `POST /appointments` | `AppointmentController.book` → `BookingService.book` → `AvailabilityService.serviceContext` + `AppointmentRepository.loadVehicleOwner` → `findCandidates` → `createAppointment` |
| `PATCH /appointments/:id` | `AppointmentController.reschedule` → `BookingService.reschedule` → `loadAppointment` + `AvailabilityService.dealershipCalendar` → `findCandidates` → `AppointmentRepository.reschedule` |
| `POST /appointments/:id/cancellation` | `AppointmentController.cancel` → `BookingService.cancel` → `loadAppointment` → `AppointmentRepository.cancel` |
| `GET /appointments`, `GET /appointments/:id` | `AppointmentController` → `BookingService.list` / `findById` → `listViews` / `findView` |

### 3.2 Booking: `POST /appointments`

The service plans what to try; the repository tries it inside one transaction
and reports what the database said.

```
BookingService.book(command)
 │
 ├─ scope check ─────────────────────────────────── 403 dealership-scope-violation
 ├─ in parallel:
 │    availability.serviceContext ───────────────── 404 dealership-not-found
 │                                                  422 service-not-offered
 │    repository.loadVehicleOwner ───────────────── 404 vehicle-not-found
 │
 └─ recordingRefusals( loop attempt = 1 … BOOKING_PLAN_ATTEMPTS )
      │
      ├─ planSlot
      │    assertWithinBookingWindow(start, clock.now())   422 start-in-the-past,
      │                                                     lead-time-violation,
      │                                                     beyond-booking-horizon
      │    serviceSlotFor   → [start, start + duration)     what the customer is told
      │    blockingSlotFor  → service + turnaround buffer   what resources are held for
      │    assertSingleCalendarDay (dealership zone)        422 service-spans-multiple-days
      │    assertWithinOpeningHours                         422 outside-opening-hours
      │    repository.findCandidates                        2 queries
      │    assertSomethingCouldWork                         422 no-skilled-technician / no-capable-bay
      │                                                     409 no-qualified-technician / no-bay-available
      │    orderCandidates(LEAST_LOADED, preferred first)
      │    candidatePairs(…, BOOKING_MAX_CANDIDATE_PAIRS)
      │
      └─ repository.createAppointment(plan, key, sha256 fingerprint of the request)
           created   → appointments_created_total + log line → 201
           replayed  → 200 with the original body
           exhausted → re-plan, because the candidate list was stale;
                       after the last attempt: 409 slot-unavailable

 on any DomainError: booking_conflicts_total{reason}; if the reason is
 no-qualified-technician, no-bay-available or slot-unavailable, attach
 alternatives from AvailabilityService.nearest. vehicle-already-booked gets
 none, because availability doesn't know where that car is booked.
```

### 3.3 The write transaction

`AppointmentRepository.createAppointment`:

```
BEGIN
  SET LOCAL lock_timeout = BOOKING_LOCK_TIMEOUT_MS

  INSERT INTO idempotency_key (key, request_fingerprint)
  VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING key
    └─ not claimed → replay():  different fingerprint → 422 idempotency-key-reused
                                still IN_FLIGHT       → 409 idempotent-request-in-flight
                                COMPLETED             → stored body (→ 200)

  for each candidate pair (technician, bay):
      SAVEPOINT candidate_attempt
      INSERT INTO appointment (…, technician_id, service_bay_id, slot)
        ok                           → RELEASE SAVEPOINT, stop
        23P01 on vehicle constraint  → ROLLBACK TO SAVEPOINT → 409 vehicle-already-booked
        23P01 on technician or bay   → ROLLBACK TO SAVEPOINT, next pair
        55P03 lock not available     → ROLLBACK TO SAVEPOINT, next pair
  no pair landed → throw, which rolls back and releases the key → "exhausted"

  INSERT INTO appointment_event (APPOINTMENT_CONFIRMED)
  INSERT INTO outbox (topic 'appointment.confirmed')
  SELECT the appointment view
  UPDATE idempotency_key SET state = 'COMPLETED', response_body = view
COMMIT

around the whole transaction:
  40P01 deadlock          → retry it, up to 3 times, with jitter
  57014 statement timeout → "exhausted" (a lost race, a 409, never a 500)
```

| Choice | Without it |
|---|---|
| A `SAVEPOINT` around each attempt | The first `23P01` aborts the transaction, and the next pair fails with `25P02` while capacity sits free. |
| A short `lock_timeout` | An insert waits for one contended technician while others are free. A twelve-way race went from 8–10 s to under 2 s, with more bookings succeeding. |
| The key claimed **inside** the booking transaction | A rolled-back booking would keep its key, and the caller's own retry would be refused for ever ([ADR 0004](adr/0004-idempotent-booking.md)). `@nestjs/idempotency` keeps keys in a separate store, so it cannot do this. |
| Throwing, not returning, when pairs run out | Returning commits the claimed key along with nothing else. |
| Event and outbox rows in the same transaction | An event could be published for a booking that rolled back. |

> **Known gap on this branch.** The key is first read inside the transaction,
> *after* `planSlot`. If the original booking took the last free pair, a retry
> is refused by `assertSomethingCouldWork` before it reaches the replay, so it
> gets a 409 instead of the original booking. Remote `main` already reads the key
> before planning, and that change has to be ported into the TypeORM repository.

### 3.4 Reschedule and cancel

**Reschedule.**

1. `loadAppointment` checks that the appointment belongs to this dealership and
   is `CONFIRMED`; otherwise the answer is `409 illegal-status-transition`.
2. The dealership calendar comes from `AvailabilityService.dealershipCalendar`.
3. `planSlot` runs with `excludeAppointmentId`, so the appointment's own current
   slot doesn't block it.
4. The savepoint loop runs as an `UPDATE` of the same row. The id and the
   customer's reference survive ([ADR 0005](adr/0005-moving-an-appointment.md)).
   An exclusion constraint compares a row only with *other* rows, so a move never
   collides with the slot it is leaving.
5. The transaction writes `APPOINTMENT_RESCHEDULED` plus an outbox row.

**Cancel.**

1. If the appointment is already `CANCELLED`, the current view is returned with
   `200`, so a retry looks the same as the first call.
2. Otherwise `assertTransition` checks the status machine.
3. One transaction sets the status and writes `APPOINTMENT_CANCELLED` plus an
   outbox row. The slot is free the moment it commits.

### 3.5 Availability

```
AvailabilityService.search
 ├─ scope check ── 403
 ├─ loadServiceContext ── dealership, opening hours, exceptions, service type
 ├─ boundedWindow ── 422 if end ≤ start or > 14 days; clipped to the horizon
 ├─ loadCalendars(window padded by duration + buffer) ── 5 queries
 └─ computeAvailability (pure, in memory) ── starts with capacity > 0
```

The read uses the same clock, lead time and horizon as the write, so it never
offers a start that `book()` would refuse outright. It can still offer one that
someone else books first. That is the 409 with alternatives in §3.2.

### 3.6 Settings that change the flow

| Variable | Default | Where it acts |
|---|---|---|
| `BOOKING_MIN_LEAD_MINUTES` | 120 | `assertWithinBookingWindow`; earliest start in availability |
| `BOOKING_HORIZON_DAYS` | 90 | Same, plus clipping of the availability window |
| `BOOKING_MAX_CANDIDATE_PAIRS` | 8 | `candidatePairs`. This cap is behind the B5 limitation. |
| `BOOKING_LOCK_TIMEOUT_MS` | 500 | `SET LOCAL lock_timeout` in each write |
| `BOOKING_PLAN_ATTEMPTS` | 3 | Re-plans before `slot-unavailable` |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 5000 | The budget behind `57014` |
| `AVAILABILITY_GRANULARITY_MINUTES` | 30 | Step between candidate starts |
| `AVAILABILITY_MAX_WINDOW_DAYS` | 14 | Widest window a search may ask for |
| `AVAILABILITY_ALTERNATIVES` | 3 | Alternatives attached to a 409 |
| `AVAILABILITY_ALTERNATIVE_HORIZON_DAYS` | 3 | How far ahead `nearest` looks |

---

## 4. Technologies

| Choice | Why |
|---|---|
| **PostgreSQL 16** with `btree_gist` and `tstzrange` | **The reason for the database choice.** Exclusion constraints make the core invariant declarative, so it holds for every writer, not just this service. MySQL has no exclusion constraints, and a document store has no cross-document invariant. |
| **NestJS 12, TypeScript, ESM** | Matches the Node and TypeScript stack. Modules give each feature a unit of dependency injection, so the `appointment → availability` boundary is enforced by the container, not just by convention. |
| **`NodeAdapter`** (`@nestjs/platform-node`) | The fastest of Nest's HTTP adapters. |
| **TypeORM** (`@nestjs/typeorm`), schema in hand-written SQL | The first-party Nest integration, used for the `DataSource`, transactions and plain lookups. The schema stays in `migrations/*.sql` with `synchronize` off, because TypeORM cannot express `tstzrange` operators or `EXCLUDE` constraints. The range queries, the `ON CONFLICT (key)` claim and the savepoint loop are raw, parameterised SQL on the transaction's own `EntityManager`. |
| **Zod** through `StandardSchemaValidationPipe` | One schema gives runtime validation, the TypeScript type and the OpenAPI document. |
| **OpenAPI generated from Zod**, not `@nestjs/swagger` | Swagger builds the document from decorators on DTO classes, which would be a second description of every payload. Generating it from the live schemas means a drift is a failing test. |
| **Luxon** | Opening hours are local wall-clock times; instants are stored in UTC. Durations are added in absolute time, so a two-hour job across a daylight-saving change still occupies two real hours. |
| **Pino** | Structured JSON logs to stdout, fast, with a root-level redaction list. |
| **Prometheus client** (`@prometheus-io/client`) | Self-hosted and vendor-neutral. A reviewer can scrape `/metrics` without signing up for anything. |
| **`@nestjs/terminus`** | Liveness and readiness probes with timeouts. |
| **Vitest, fast-check, Testcontainers** | Unit and property tests run in about a second with no Docker. The integration tests use a real PostgreSQL, because the invariant under test *is* a Postgres feature, and a mock would assert nothing. |
| **Docker Compose** | `postgres`, then a one-shot `migrate`, then `seed` and `api`, from an empty volume. |

Considered and not used:

| Tool | Why not |
|---|---|
| `@nestjs/idempotency` | Its keys can't share the booking's transaction ([ADR 0004](adr/0004-idempotent-booking.md)). |
| OpenTelemetry | Deliberately cut ([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)); see §5. |
| `@nestjs/observe` | A hosted service the scaffold wired in by default. Removed. |

---

## 5. Observability

The strategy is self-hosted and vendor-neutral, so a reviewer can run all of it
locally. A request's **correlation id** ties together its response, its logs and
any problem document.

**Logging.**
- Pino JSON goes to stdout. The container runtime collects it, so the service
  owns no log files.
- Every line carries `correlationId` and `dealershipId` from `AsyncLocalStorage`.
  No logger is passed through function signatures.
- Customer `fullName`, `email` and `phone` are redacted once, at the root logger,
  along with the `authorization` and `idempotency-key` headers.
- Successful bookings log one line. Deadlock retries and lock-wait timeouts log
  warnings. 5xx responses log the stack.
- The id is echoed in `x-correlation-id` and in every problem+json body. A
  reviewer with a failing cURL can go straight to that request's log lines.

**Metrics** (`GET /metrics`):

| Metric | What a change in it means |
|---|---|
| `http_request_duration_seconds{method,route,status}` | Rate, errors and latency per route, labelled by pattern so ids never explode the label count. |
| `booking_conflicts_total{reason}` | Refusals by `type`. A spike in `no-bay-available` means one resource is hot; a spike in `lead-time-violation` points at a client or the clock. Different pages, different responders. |
| `appointments_created_total{service_type}` | The business number. |
| `availability_search_duration_seconds` | The read path, which is the one users feel. |
| `bay_utilisation_ratio{dealership}` | Booked bay-minutes over sellable bay-minutes for the dealership's *local* day, computed on scrape and cached briefly. |

**Health.**
- `/healthz` has no dependencies.
- `/readyz` checks the connection **and** pending migrations, so a replica ahead
  of its schema refuses traffic instead of failing bookings.

**Tracing.** OpenTelemetry was planned and deliberately cut
([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)). With one service
and one database, the correlation id answers the same questions for a fraction
of the dependency weight. The seam is a single interceptor if a second service
ever joins the path.

---

## 6. How GenAI was used in the design phase

The full dated log, written while building, is
[`ai-collaboration.md`](ai-collaboration.md). This section summarises how the AI
shaped the *design*.

**Working rule:** no business rule is accepted until a test exists that fails
when the rule is removed. AI output was treated as a hypothesis until something
outside the AI confirmed it.

### What the AI was asked to do, and what came of it

1. **Act as a design adversary before writing any code.** It broke the brief's
   three requirements into **36 concrete scenarios** across happy paths,
   conflicts, calendar edges, lifecycle, validation, operations and failure
   modes. It also surfaced **18 ambiguities**, each with a recommended default.
   These became the test matrix and the assumption register in
   [`build-plan.md`](build-plan.md), and the user stories in
   [`user-stories.md`](user-stories.md).
2. **Name the hard problem.** The analysis showed that requirement 2 ("check a
   bay and a technician are available before confirming") is a check-then-act
   race when implemented literally. That moved the schema invariant to the first
   milestone, ahead of all application code, and produced
   [ADR 0002](adr/0002-exclusion-constraints.md). The alternatives considered
   were `SELECT … FOR UPDATE`, `SERIALIZABLE`, and exclusion constraints.
3. **List the traps before they were hit.** The `SAVEPOINT` needed to retry after
   a `23P01`, half-open versus closed ranges, and daylight-saving duration
   arithmetic were written into `AGENTS.md` as rules before the code existed. The
   savepoint was then built in rather than debugged.
4. **Evaluate first-party packages.** The AI checked `@nestjs/idempotency`
   against the design and found it can't share the booking transaction, which is
   the whole mechanism ([ADR 0004](adr/0004-idempotent-booking.md)).
5. **Draft the structure, and redraft it.** The first layout used a `domain/`,
   `application/`, `infrastructure/` folder per layer. It moved to feature
   modules, then onto the team's house NestJS kit, and recently split
   `scheduling` into `availability` and `appointment` along the ADR 0003 line.
   Each move was checked against a green suite and a rebuilt `dist`
   ([ADR 0001](adr/0001-layering.md)).

### Where the AI was wrong, and what caught it

| Claim or output | What caught it | Design effect |
|---|---|---|
| A confident MVCC argument that an `UPDATE` moving a row onto its own range would violate the constraint, with a two-statement workaround | A twenty-line probe against real PostgreSQL: the update succeeds | The workaround was dropped. Rescheduling is a plain `UPDATE` ([ADR 0005](adr/0005-moving-an-appointment.md)). |
| The scaffold's default `@nestjs/observe`, sending telemetry to a hosted service | Review of generated defaults | Replaced with the self-hosted strategy in §5. |
| `z.uuid()` in the request schemas, stricter than Postgres' `uuid` type | The first real HTTP request against the seeded data | `z.guid()`, plus a regression test. Fixtures had shared the wrong assumption. |
| A first fix for 500s under contention (a savepoint theory) that made them worse | Reading the actual log line: `57014` | The short `lock_timeout` design: contention means try the next pair, not queue. |
| "Retries are safe" for idempotency | Capturing the scenarios against a live stack | The read-before-plan fix on remote `main` (still to be ported here, §3.3). |

### What the AI was genuinely good at

- Enumerating scenarios and ambiguities quickly and broadly.
- Boilerplate whose correctness a test can check: migrations, Zod schemas,
  OpenAPI plumbing, fixtures and the seed.
- Drafting documentation that could then be checked line by line against the
  code.

### What stayed human

- Every accept or reject decision.
- The choice of the invariant's home (the schema).
- The rule that a test must be seen to fail before it counts. For example, the
  half-open `<` was mutated to `<=` and three tests went red.
- Deciding what *not* to build: tracing, the overrun cascade, bulk reassignment.
