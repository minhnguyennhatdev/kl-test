# System design: Unified Service Scheduler

This document describes **this repository**: the NestJS service that implements
Scenario A of the Keyloop brief, the Unified Service Scheduler, as the backend
layer. It covers everything the brief asks of a System Design Document:

| Brief asks for | Section |
|---|---|
| An architecture diagram | [§1](#1-architecture) |
| A brief description of each component's role | [§2](#2-core-business-modules) |
| An explanation of the data flow | [§3](#3-data-flow) |
| Chosen technologies, with justifications | [§4](#4-technologies) |
| The observability strategy | [§5](#5-observability) |
| How GenAI assisted the design phase | [§6](#6-how-genai-was-used-in-the-design-phase) |
| Assumptions made where a requirement is unclear | [§7](#7-ambiguities-and-assumptions) |
| Scalability, performance, reliability, maintainability ("build for the future") | [§8](#8-building-for-the-future) |
| Where each file lives | [§1.3](#13-code-layout) |
| What the tests prove | [§9](#9-tests) |

The brief's three core requirements map to the code like this:

| Requirement | Where it is met |
|---|---|
| **R1** Resource-constrained booking: vehicle, service type, dealership, desired time | `POST /appointments` takes exactly those four ([§3.2](#32-booking-post-appointments)). The technician and bay are assigned by the system. |
| **R2** Real-time availability check: a bay **and** a qualified technician for the **entire** duration | `planSlot` and `findCandidates` choose candidates; two exclusion constraints make the check atomic with the write ([§3.3](#33-the-write-transaction), [§2.3](#23-the-invariant-underneath-both)). |
| **R3** Confirmed appointment record: customer, vehicle, technician, bay | The `appointment` row, written in the same transaction as its audit event and outbox message, and returned as `AppointmentView`. |

Related documents:

- The requirements as user stories with acceptance criteria: [`user-stories.md`](user-stories.md).
- Every scenario, what proves it, and captured output from a running stack: [`scenarios.md`](scenarios.md).
- The build plan, test matrix and cut lines: [`build-plan.md`](build-plan.md).
- Why each decision went the way it did: the [ADRs](adr/).
- How to run it: [`README.md`](../README.md).

Two ideas shape everything below:

- **The booking invariant lives in the schema.** Two GiST `EXCLUDE`
  constraints make a double-booked technician or bay impossible to
  store ([ADR 0002](adr/0002-exclusion-constraints.md)). The application picks
  good candidates; the database refuses bad ones.
- **Reads are advisory, writes are authoritative**
  ([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). That split is
  also the module boundary: `availability` is the read side and `appointment` is
  the write side.

---

## 1. Architecture

![Tech design: clients, the NestJS request pipeline and modules, and PostgreSQL](images/tech-design.webp)

*Overview. Clients reach the API through one request pipeline; the domain stays
pure, repositories talk to PostgreSQL, and the booking invariant lives in the
schema. "Scheduling module" in the picture is now two modules, `availability`
and `appointment` ([§1.2](#12-module-dependencies)), and the `appointment`
table has two exclusion constraints, technician and bay: `0008` dropped the
vehicle one ([§2.3](#23-the-invariant-underneath-both)).*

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
 │  service            AvailabilityService  ◄────────────  AppointmentService │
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
 │  appointment: 2 × EXCLUDE USING gist (technician | bay, slot &&)          │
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
   160 unit tests run in about a second with no Docker.

Services are plain `@Injectable()` classes, injected by class, with no interface
tokens ([ADR 0001](adr/0001-layering.md)).

### 1.3 Code layout

```
src/
├── app.module.ts            RootModules + FeatureModules
├── main.ts                  bootstrap → useLogger → appConfig → listen
├── commons/                 cross-cutting; knows about no feature
│   ├── constants/           time constants, SQLSTATEs, the error-code catalogue
│   ├── dtos/                shared page query (limit, offset)
│   ├── exceptions/          DomainError
│   ├── filters/             problem+json
│   ├── interceptors/        RED metrics, labelled by route pattern
│   ├── modules/
│   │   ├── clock/           ClockService
│   │   ├── correlation/     AsyncLocalStorage request context
│   │   ├── logger/          SystemLogger (Pino)
│   │   ├── metrics/         MetricsService (Prometheus)
│   │   └── openapi/         generated contract, and the demo harness route
│   └── time/                pure: half-open TimeSlot algebra, IANA zone helpers
├── configs/
│   ├── configuration.ts     frozen `config`, Zod-validated at import
│   ├── root.config.ts       RootModules
│   ├── app.config.ts        global prefix, shutdown hooks
│   └── route.config.ts      ROUTER — every path in one place
├── databases/
│   └── postgres/            postgres.module · data-source · entities (TypeORM)
│                            migrator · range
├── modules/
│   ├── health/              liveness and readiness
│   ├── reference/           the catalogue a booking is assembled from
│   ├── availability/        the advisory read side: free starts, alternatives,
│   │                        and the dealership calendar both come from
│   │   ├── availability.module.ts    exports AvailabilityService only
│   │   ├── availability.types.ts     queries, ServiceContext, calendar shapes
│   │   ├── availability.controller.ts · .service.ts · .repository.ts
│   │   ├── dtos/            Zod schemas; the OpenAPI document is generated from these
│   │   └── domain/          pure: opening hours, slot arithmetic
│   └── appointment/         the authoritative write side: book, move, cancel, read
│       ├── appointment.module.ts     imports AvailabilityModule
│       ├── appointment.types.ts      commands, results, repository shapes
│       ├── appointment.controller.ts · appointment.service.ts · appointment.repository.ts
│       ├── dtos/
│       └── domain/          pure: booking policy, status machine, qualification,
│                            assignment
└── cli/                     migrate, seed, openapi — compiled so they ship in the image

migrations/                  plain forward-only SQL. 0004 holds the invariant;
                             0007 and 0008 simplify the vehicle (ASM-17)
tests/                       mirrors src/ path for path
├── *.spec.ts                unit and property — no Docker, ~300ms
├── *.int-spec.ts            real PostgreSQL via Testcontainers
└── support/                 container bootstrap, fixtures, service wiring, test doubles
scripts/race.ts              the committed concurrency proof
harness/index.html           one-file demo client, served at /harness
requests.http                worked examples, ready to send from an editor
docs/
├── system-design.md         how a request flows from API to database
├── user-stories.md          the brief's requirements as stories, and what proves them
├── scenarios.md             every scenario, what proves it, captured output
├── build-plan.md            the plan, test matrix and cut lines it was built from
├── ai-collaboration.md      how AI was used, phase by phase
├── video-script*.md         the walkthrough, short and full
├── api/openapi.json         generated; a test fails if it drifts
├── images/                  the diagrams in system-design.md
└── adr/                     why, not what
```

The layout and the naming follow the house kit,
[`minhnguyennhatdev/NESTJS-KIT`](https://github.com/minhnguyennhatdev/NESTJS-KIT):
`commons/` · `configs/` · `databases/<engine>/` · `modules/<feature>/`, the
`RootModules` / `FeatureModules` split, `appConfig(app)` and `ROUTER`. Services
are plain `@Injectable()` classes injected by class, without the kit's interface +
`Symbol` token + `implements/` indirection. Imports go
through `@app`, `@commons/*`, `@configs/*`, `@databases/*` and `@modules/*`.
[ADR 0001](adr/0001-layering.md) records what was adopted, what was adapted
for this stack, and why.

---

## 2. Core business modules

This section covers the two modules that hold the business logic:
`availability` answers "when could this job happen?", and `appointment` books,
moves and cancels. The rest of the code is plumbing (bootstrap, logging,
metrics, the reference catalogue, health checks, CLIs); [§1.3](#13-code-layout)
says where each piece lives.

### 2.1 `modules/availability`: the advisory read side

Exports only `AvailabilityService`.

| Part | Role |
|---|---|
| `AvailabilityController` | `GET /api/v1/dealerships/:dealershipId/availability?serviceTypeCode&from&to&granularityMinutes` |
| `AvailabilityService.search` | Checks the scope (`403`), loads the service context, bounds the window (end after start, at most 14 days, clipped to the booking horizon), computes the grid, pages it with `limit` and `offset` (the `total` counts the whole window), and records `availability_search_duration_seconds`. |
| `AvailabilityService.nearest` | The nearest starts **with capacity above zero** around a desired time, from one day before to `AVAILABILITY_ALTERNATIVE_HORIZON_DAYS` after. Used to enrich a 409. |
| `AvailabilityService.serviceContext` / `dealershipCalendar` | The module's API for the appointment module: dealership time zone, turnaround buffer, opening hours, and the service type's duration and requirements. |
| `AvailabilityRepository.loadServiceContext` | Dealership, weekly opening hours, dated exceptions and service type. Raises `404 dealership-not-found` or `422 service-not-offered`. |
| `AvailabilityRepository.loadCalendars` | **Five queries, whatever the window's size**: qualified technician ids, capable bay ids, and the shifts, live appointments and blackouts that touch the window. The window is padded by duration plus buffer, so a booking that starts just outside it is still seen. |
| `domain/opening-hours.ts` | Weekly windows, lunch splits and dated closures, resolved to instants for a local date. A job must fit inside **one** window. |
| `domain/availability.ts` | `computeAvailability`: for each local date, each opening window and each step, skip starts before `now + lead time` or that would overrun the window. Then count technicians (on shift, not booked, not blacked out) and bays free for the *blocking* range. Every start that fits is kept, with `capacity = min(technicians, bays)`: **0 means taken**. If nobody at the dealership could ever do the job, the grid is empty. `nearestSlots` ranks starts with capacity by distance from the desired time. |
| `dtos/availability.dto.ts` | Zod query and response schemas, plus `toSlotView`. |
| `availability.types.ts` | `ServiceContext`, `DealershipCalendar`, query and calendar shapes. |

### 2.2 `modules/appointment`: the authoritative write side

Imports `AvailabilityModule`.

| Part | Role |
|---|---|
| `AppointmentController` | `POST /appointments` (requires `Idempotency-Key`), `GET /appointments`, `GET /appointments/:id`, `PATCH /appointments/:id` (reschedule), `POST /appointments/:id/cancellation`. It reads headers, turns the DTO into a command and picks `201` or `200`. It decides nothing. |
| `AppointmentService.book` | Scope check, then the service context and the vehicle owner loaded in parallel, then a bounded loop: `planSlot` followed by `createAppointment`. Re-plans when every candidate pair was lost, and answers `409 slot-unavailable` after `BOOKING_PLAN_ATTEMPTS`. Details in [§3.2](#32-booking-post-appointments). |
| `AppointmentService.planSlot` | Shared by booking and rescheduling. Runs the domain policy checks, builds the service and blocking ranges, calls `findCandidates`, separates "never" from "not then", ranks the candidates and caps the pairs. |
| `AppointmentService.recordingRefusals` | Wraps every refusal. Counts `booking_conflicts_total{reason}`, and for not-then refusals attaches `alternatives` from `AvailabilityService.nearest`. If that lookup fails, the original error is kept. |
| `AppointmentService.reschedule` / `cancel` / `findById` / `list` | The lifecycle operations ([§3.4](#34-reschedule-and-cancel)). |
| `AppointmentRepository.loadVehicleOwner` | Vehicle plus customer, for this dealership only. An unknown vehicle id and another dealership's car both come back as "not found". |
| `AppointmentRepository.findCandidates` | Two queries. Each returns every technician (or bay) with the required skills (or capabilities), whether it is free for the blocking range (shift covers it, no blackout, no live appointment), and how many appointments it has that day. |
| `AppointmentRepository.createAppointment` | The write transaction: idempotency claim, one savepoint per candidate pair, event and outbox rows, stored response. Retries a deadlock. Details in [§3.3](#33-the-write-transaction). |
| `AppointmentRepository.reschedule` / `cancel` | The same savepoint loop as an `UPDATE` of the same row, and a status change, each with its event and outbox rows. |
| `AppointmentRepository.findCompletedBooking` | Reads an `Idempotency-Key` **before** anything is planned. A different request body under the same key is `422 idempotency-key-reused`; a finished booking returns its stored response. An uncommitted claim is invisible here, so an in-flight retry is left to the transaction. |
| `AppointmentRepository.findView` / `listViews` | Reads, always scoped to the dealership. `listViews` filters by time window, status, technician and vehicle, and returns one page plus a `total`, from two statements built on the same filter so the count can't drift from the rows. |
| `domain/booking-policy.ts` | Lead time, horizon, past start, single calendar day, shift coverage, and the service range to blocking range conversion. |
| `domain/appointment-status.ts` | The status machine: `CONFIRMED → IN_PROGRESS → COMPLETED`; `CONFIRMED` or `IN_PROGRESS → CANCELLED`; `CONFIRMED → NO_SHOW → IN_PROGRESS`, for a customer who arrives late. `COMPLETED` and `CANCELLED` are terminal. `holdsResources()` mirrors the constraint predicate. |
| `domain/assignment-strategy.ts` | `orderCandidates`: least-loaded first, with a preferred technician moved to the front only if eligible. `candidatePairs`: walks technician × bay *diagonally*, so the first `min(T, B)` attempts use every technician and every bay once. |
| `domain/qualification.ts` | Set containment of skills and capabilities, reporting what is missing. |
| `dtos/` | Zod schemas for book, reschedule, cancel and list, plus `AppointmentView`. The OpenAPI document is generated from these. |

### 2.3 The invariant underneath both

Neither module decides on its own that a slot is free. The final word belongs
to `migrations/0004_appointments.sql`:

```sql
slot tstzrange NOT NULL,                                 -- service range + turnaround buffer
CHECK (lower_inc(slot) AND NOT upper_inc(slot)),          -- half-open, enforced
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED'),
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

The constraints have these consequences:

- **The turnaround buffer** is part of `slot`, so the same constraint enforces it.
- **Cancelling frees the slot** because of the `WHERE` predicate. There is no
  separate code path for it.
- **`NO_SHOW` deliberately keeps its slot.**
- **Skills and capabilities** are `text[]` with GIN indexes, and qualification is
  set containment (`@>`).
- **A vehicle is not a held resource.** 0004 also created a vehicle constraint;
  `0008` dropped it, so the same car may have overlapping appointments (ASM-17).

### 2.4 Core tables

The tables the booking logic reads and writes, from `migrations/`. Every table
also has an `id` (uuid primary key) and most have `created_at`; those are left
out below. Customer, vehicle and the audit trail are listed briefly at the end.

```
dealership ─┬─ opening_hours / opening_exception      when the workshop is open
            ├─ service_type                           what job, how long, what it needs
            ├─ technician ─┬─ technician_shift        who, and when they work
            │              └─ resource_blackout       when they can't
            ├─ service_bay ── resource_blackout       which ramp, and when it's out
            └─ appointment ── idempotency_key         the booking, and its retry guard
```

**`dealership`**: one service department, and the settings every booking there follows.

| Column | What it is for |
|---|---|
| `name` | Display name. |
| `timezone` | The IANA zone (e.g. `Europe/London`). Opening hours are local wall-clock times; this turns them into the UTC instants everything else is stored in. |
| `turnaround_buffer_minutes` | The gap held after every job before its technician and bay can start the next one (ASM-11). Default 0. |

**`opening_hours`**: the weekly timetable.

| Column | What it is for |
|---|---|
| `dealership_id` | Whose timetable. |
| `weekday` | ISO day, 1 = Monday. |
| `opens` / `closes` | Local times. Two rows on one day make a lunch break; a job must fit inside one row. |

**`opening_exception`**: one-off dates that override the timetable.

| Column | What it is for |
|---|---|
| `on_date` | The local date it applies to. One per dealership per date. |
| `is_closed` | `true` for a bank holiday: no bookings that day. |
| `opens` / `closes` | Different hours for that day, when not closed. |
| `reason` | Why, for the people reading it. |

**`service_type`**: a job the dealership offers.

| Column | What it is for |
|---|---|
| `code` | The stable name a client books by (e.g. `FULL_SERVICE`), unique per dealership. |
| `name` | Display name. |
| `duration_minutes` | How long the job takes (ASM-5). Sets the length of the booking. |
| `required_skills` | Skills a technician must have *all* of to do it (ASM-8). |
| `required_capabilities` | Equipment a bay must have all of, such as `EV_CHARGER` or `ALIGNMENT_RIG`. |

**`technician`**: a person who can be assigned.

| Column | What it is for |
|---|---|
| `dealership_id` | Where they work. |
| `full_name` | Display name. |
| `skills` | What they're qualified for, matched against `required_skills` by set containment (`@>`, GIN-indexed). |

**`service_bay`**: a ramp or workspace that can be assigned.

| Column | What it is for |
|---|---|
| `dealership_id` | Where it is. |
| `name` | Display name, unique per dealership. |
| `capabilities` | Equipment it has, matched against `required_capabilities`. |

**`technician_shift`**: when a technician is at work, as concrete time ranges rather than a recurring rule.

| Column | What it is for |
|---|---|
| `technician_id` | Whose shift. |
| `slot` | The shift as a half-open UTC range. A booking must sit inside one. Shifts for one technician can't overlap. |

**`resource_blackout`**: time a technician or bay can't be used: sickness, holiday, maintenance.

| Column | What it is for |
|---|---|
| `technician_id` / `service_bay_id` | Which resource. Exactly one is set. |
| `slot` | The unavailable range, same type as an appointment's, so availability checks both the same way. |
| `reason` | Why, for the people reading it. |

**`appointment`**: the booking itself. R3's "confirmed appointment record".

| Column | What it is for |
|---|---|
| `dealership_id` | Which dealership. Every read is scoped by it. |
| `customer_id` | Who the booking is for. |
| `vehicle_id` | Which car. Not checked for overlaps (ASM-17). |
| `service_type_id` | Which job. Its duration and requirements were used to plan the booking. |
| `technician_id` | The technician the system assigned. |
| `service_bay_id` | The bay the system assigned. |
| `service_starts_at` / `service_ends_at` | The time the customer is told. |
| `slot` | The time the technician and bay are actually held: the service time plus the turnaround buffer, half-open `[start, end)`. **The two exclusion constraints in §2.3 run on this column.** |
| `status` | `CONFIRMED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED` or `NO_SHOW`. Only `CANCELLED` frees the slot. |
| `notes` | Free text from the advisor. |
| `updated_at` | Last change, kept by a trigger so no code path can forget it. |

**`idempotency_key`**: makes "Book" safe to send twice (US-9).

| Column | What it is for |
|---|---|
| `key` | The client's `Idempotency-Key` header. Claimed inside the booking transaction, so only one request can own it. |
| `request_fingerprint` | A hash of the request body. The same key with a different body is refused with `422`. |
| `state` | `IN_FLIGHT` while the first request runs, `COMPLETED` once it has an answer. |
| `response_status` / `response_body` | The stored answer, returned as-is to a retry. |
| `appointment_id` | The booking this key created. |
| `completed_at` | When the answer was stored. |

The rest, briefly:

| Table | What it is for |
|---|---|
| `customer` | Name and contact details of the vehicle's owner. |
| `vehicle` | Make, model, year, and its `customer_id`. A booking names the car by its `id`, as the brief asks for "a specific vehicle". |
| `appointment_event` | Append-only audit trail: `event_type`, `payload`, `actor`, `occurred_at` for every booking, move and cancellation. |
| `outbox` | Messages such as `appointment.confirmed` (`topic`, `payload`), written in the booking transaction so nothing is announced for a booking that rolled back. `published_at` is for a relay that is out of scope. |

---

## 3. Data flow

![User-story flow: browse, book, the two checks, and what happens later](images/user-story-flow.webp)

*The booking journey as a user sees it, with the scenario ids from
[`scenarios.md`](scenarios.md) on each outcome. The sections below follow the
same request through the code. E3 in the amber box predates `0008`: the same car
at an overlapping time now books (ASM-17).*

Each booking passes two checks, in this order:

1. Can this ever work? If the answer is no, the user gets an error (red box) and no other times, because waiting wouldn't help. Examples are a car this dealership doesn't hold, a service it doesn't offer, or a time outside opening hours.
2. Is it free right now? If not, the user gets a 409 with the nearest times that are free (amber box). Picking one of those times (ASM-3) leads to a successful booking.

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
| `POST /appointments` | `AppointmentController.book` → `AppointmentService.book` → `AvailabilityService.serviceContext` + `AppointmentRepository.loadVehicleOwner` → `findCandidates` → `createAppointment` |
| `PATCH /appointments/:id` | `AppointmentController.reschedule` → `AppointmentService.reschedule` → `loadAppointment` + `AvailabilityService.dealershipCalendar` → `findCandidates` → `AppointmentRepository.reschedule` |
| `POST /appointments/:id/cancellation` | `AppointmentController.cancel` → `AppointmentService.cancel` → `loadAppointment` → `AppointmentRepository.cancel` |
| `GET /appointments`, `GET /appointments/:id` | `AppointmentController` → `AppointmentService.list` / `findById` → `listViews` / `findView` |

### 3.2 Booking: `POST /appointments`

The service plans what to try; the repository tries it inside one transaction
and reports what the database said.

```
AppointmentService.book(command)
 │
 ├─ scope check ─────────────────────────────────── 403 dealership-scope-violation
 ├─ repository.findCompletedBooking(key, fingerprint)
 │    finished booking under this key ───────────── 200, the stored response
 │    same key, different request ───────────────── 422 idempotency-key-reused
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
 alternatives from AvailabilityService.nearest.
```

### 3.3 The write transaction

`AppointmentRepository.createAppointment`:

```
BEGIN
  SET LOCAL lock_timeout = BOOKING_LOCK_TIMEOUT_MS

  INSERT INTO idempotency_key (key, request_fingerprint)
  VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key     (key is its only unique)
    └─ not claimed → replay():  different fingerprint → 422 idempotency-key-reused
                                still IN_FLIGHT       → 409 idempotent-request-in-flight
                                COMPLETED             → stored body (→ 200)

  for each candidate pair (technician, bay):     a nested trx.transaction()
      SAVEPOINT typeorm_1
      INSERT INTO appointment (…, technician_id, service_bay_id, slot)
        ok                           → RELEASE SAVEPOINT, stop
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

**Why the key is also read before planning.** The claim inside the transaction
is what makes two *simultaneous* retries safe, but it is reached only after a
pair has been planned. If the original booking took the last free pair, the
planner would refuse the retry as full, because it can't tell a retry from a
rival. So `book()` answers a finished key first, with one primary-key read.
A genuine rival with a fresh key is still refused exactly as before
([ADR 0004](adr/0004-idempotent-booking.md), and E4 in
[`scenarios.md` §4](scenarios.md#4--what-capturing-this-found)).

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
 ├─ computeAvailability (pure, in memory) ── the whole grid; a full start is capacity 0
 └─ page: slice by offset and limit ── total = every start in the window
```

A full start stays on the grid at capacity 0, because "ten o'clock is taken" and
"we don't work at ten" are different answers. An empty grid means the dealership
can't do this job at all. Alternatives are drawn only from starts with capacity.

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
| **TypeORM** (`@nestjs/typeorm`), schema in hand-written SQL | The first-party Nest integration, used for the `DataSource`, transactions and plain lookups. The schema stays in `migrations/*.sql` with `synchronize` off, because TypeORM cannot express `tstzrange` operators or `EXCLUDE` constraints. Every query goes through the query builder or the entity manager. Range and array operators (`&&`, `@>`) are written as expressions inside `where`, with named parameters, and each candidate attempt is a nested `transaction()`, which TypeORM runs as a `SAVEPOINT`. The only raw statement is `SET LOCAL lock_timeout`. |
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

How AI was used in every phase, from user stories to testing and docs, is in
[`ai-collaboration.md`](ai-collaboration.md). This section summarises how it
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
| "Retries are safe" for idempotency | Capturing the scenarios against a live stack: a retry of a booking that took the last pair got someone else's 409 | The key is now read before planning (§3.3). Its test passed throughout because its fixture had spare capacity. |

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

---

## 7. Ambiguities and assumptions

The brief asks for a reasonable assumption wherever a requirement is unclear.
This build makes 18. "Reverse" is what it would cost to change the assumption:
**core** means the schema or the central design depends on it, **expensive**
means a rework, and **cheap** means configuration or a new column.

| # | Ambiguity | Assumption taken | Reverse |
|---|---|---|---|
| ASM-1 | Who picks the technician and bay? | **The system assigns them.** The request carries vehicle, service type, dealership and desired time only, exactly as R1 words it. `preferredTechnicianId` is a soft hint that reorders candidates and never makes an unqualified or busy technician eligible. | cheap |
| ASM-2 | Is finding a free time in scope? | **Yes.** `GET /availability` is advisory and may be stale; `POST /appointments` is authoritative. This split is the central design idea and the module boundary. | core |
| ASM-3 | What happens on a conflict? | **409 with the three nearest viable alternatives**, so an advisor can offer them while the customer is on the phone. | cheap |
| ASM-4 | Several services in one appointment? | **One service type per appointment.** A bundle changes duration, the union of required skills, and possibly the number of resources. | expensive |
| ASM-5 | Where does duration come from? | **A fixed property of the service type.** Per-model labour times exist in a real dealer system; an override field is reserved and unused. | cheap |
| ASM-6 | Can a technician work two cars at once? | **No.** One technician, one vehicle, for the whole duration. | core |
| ASM-7 | How long is a bay occupied? | **The whole duration**, not just lift time. | core |
| ASM-8 | What does "qualified" mean? | **Set containment**: the technician holds every skill the service type requires. Certification expiry is a future column, not enforced. | cheap |
| ASM-9 | Opening hours and shifts? | **In scope and modelled.** The brief never mentions them; without them the system books a service at 3 am on Christmas Day. | core |
| ASM-10 | Multi-day services? | **Not supported.** A booking fits inside one opening window and one shift. Bodywork is excluded. | expensive |
| ASM-11 | Turnaround time between jobs? | **Per dealership, default 0.** Held as part of the blocking range, so the same constraint enforces it. | cheap |
| ASM-12 | How soon, and how far ahead? | **At least 2 hours ahead, at most 90 days out.** Both configurable. | cheap |
| ASM-13 | Who is "a user"? | **A service advisor**, through an advisor-facing API. Auth is stubbed as a header carrying a dealership scope; the identity-provider seam is not wired. | cheap |
| ASM-14 | One dealership or many? | **Many.** Every query is scoped by `dealership_id`, which is also the natural sharding key (§8). | core |
| ASM-15 | Cancellation rules? | **Any time, free, slot released immediately.** | cheap |
| ASM-16 | Notifications? | **Out of scope**, behind an `appointment.confirmed` outbox row written in the booking transaction. | cheap |
| ASM-17 | Can a vehicle be double-booked? | **Yes, it isn't checked.** The brief constrains a booking by bay and technician only, so the vehicle is not a held resource: one car may have two jobs at once, or be booked separately by customers who share it. 0004 once enforced it with a third exclusion constraint; `0008` dropped it. | core |
| ASM-18 | Parts, loan cars, drop-off or wait? | **Out of scope**, named as the seam to the Supply domain. | cheap |

Two further decisions that aren't obvious:

- **`NO_SHOW` keeps its slot; only `CANCELLED` frees it.** The workshop's time was
  set aside, and the customer may still arrive. It is a single predicate on the
  exclusion constraints.
- **Technician shifts are stored as concrete time ranges**, not recurrence rules
  evaluated per query. Recurrence plus exceptions plus daylight saving is a
  correctness minefield; concrete ranges make availability an ordinary range
  query.

---

## 8. Building for the future

The brief asks the design to consider scalability, performance, reliability,
maintainability and observability. Observability is §5; the other four follow.

**Scalability.**

- The API holds no state between requests. Instances can be added behind a load
  balancer with no coordination, because the invariant lives in the database,
  not in any one process.
- Reads scale sideways. Availability is advisory by design, so it can be served
  from a read replica at no cost to correctness. Writes stay on the primary,
  where the exclusion constraints decide.
- **`dealership_id` is the sharding key.** No operation crosses a dealership,
  so the data partitions along a line the business already draws (ASM-14).

**Performance.**

- Availability costs **five queries whatever the window**. Every shift, booking
  and blackout touching the window is fetched once and subtracted in memory. A
  test asserts that an hour and a week cost the same.
- Under contention, a write moves on rather than queueing. A short
  `lock_timeout` turns a wait on someone else's uncommitted row into "try the
  next pair". Lowering it from 1500 ms to 500 ms took a twelve-way race from
  8–10 s to under 2 s, with more bookings succeeding.
- The first thing to break under load is one hot slot, such as 08:00 on a
  Monday. The levers are configuration (`BOOKING_LOCK_TIMEOUT_MS`,
  `BOOKING_MAX_CANDIDATE_PAIRS`, `BOOKING_PLAN_ATTEMPTS`), and `scripts/race.ts`
  measures any change to them.

**Reliability.**

- Correctness doesn't depend on the application. A double booking is impossible
  from this service, a future admin tool, a migration or `psql`.
- Every way a write can lose a race is translated, never leaked as a 500:
  - `23P01` and `55P03` → try the next pair
  - `40P01` → retry the transaction
  - `57014` → `409`
- Idempotency keys share the booking's transaction, so a crash mid-booking
  leaves nothing behind and a retry is safe. The audit event and outbox message
  commit with the booking or not at all.
- Migrations are forward-only and run before the API starts. `/readyz` refuses
  traffic while any are pending. Shutdown hooks drain in-flight bookings during
  a rolling deploy.

**Maintainability.**

- **Two feature modules** follow the read/write split, with one allowed
  dependency (`appointment → availability`).
- **The business rules are pure** and tested in about a second with no Docker:
  160 unit and property tests.
- **The invariant is tested in SQL alone**, against a real PostgreSQL, with no
  application code involved.
- **One Zod schema per payload** validates requests, types the handler and
  generates the OpenAPI document. A test fails if the committed contract drifts.
- **Every route path lives in `ROUTER`**, and every error code has a single
  status mapping.
- **Every decision that wasn't obvious has an ADR.**

**Known limits**, stated rather than discovered:

- Assignment is greedy past a cap of 8 candidate pairs (B5).
- An overrun doesn't push the day back (D4).
- Nothing relays the outbox yet.
- A sick technician's booked jobs aren't reassigned (F1).
- Auth is stubbed.
- Idempotency keys are never cleaned up; a retention job is noted, not written.
- No tracing: cut on purpose ([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)).

---

## 9. Tests

### The invariant, proved without application code

`tests/databases/postgres/appointment-constraints.int-spec.ts` contains **no
application code**. It asserts that the database by itself cannot hold a double-booked
workshop:

- back-to-back bookings (09:00–10:00 then 10:00–11:00) are **accepted** — ranges
  are half-open `[start, end)`, so adjacency is not overlap;
- overlapping bookings are rejected for the **technician** and the **bay**
  independently; the same **vehicle** may overlap itself, because a car is not a
  held resource;
- a booking whose *tail* runs into an existing one is rejected, even though its
  start time is free;
- a turnaround buffer blocks a literally adjacent booking, through the same
  mechanism rather than a second code path;
- cancelling releases the slot; a **no-show does not**;
- **twelve simultaneous bookings for one slot produce exactly one row** and eleven
  `23P01`s;
- two open transactions competing for one technician serialise, and the loser is
  rejected rather than reading stale availability.

```
 Test Files  1 passed (1)
      Tests  12 passed (12)
```

### The rules, and why they are pure

The rules live in three pure folders, and nothing else lives there: `src/commons/time/`
(time primitives), `src/modules/availability/domain/` and
`src/modules/appointment/domain/`. No Nest decorator, no I/O, no call to `Date.now()`
— time arrives through the injected `ClockService` — so all of it is exercised
without Docker in under a second.

| Module | Rule it owns |
|---|---|
| `commons/time/time-slot.ts` | Half-open `[start, end)` interval algebra: overlap, adjacency, containment, turnaround buffers. Durations are added in absolute milliseconds. |
| `commons/time/zone.ts` | The only place wall-clock time meets absolute time, through the dealership's IANA zone. |
| `availability/domain/opening-hours.ts` | Weekly windows, lunch splits, dated exceptions. A job must fit inside **one** window. |
| `appointment/domain/qualification.ts` | Set containment of skills and capabilities, with the missing items reported for the error response. |
| `appointment/domain/booking-policy.ts` | Lead time, booking horizon, single-calendar-day, shift coverage, the service-to-blocking-range conversion. |
| `appointment/domain/appointment-status.ts` | The status machine, and `holdsResources()` mirroring the exclusion-constraint predicate. |

Two of those tests are worth calling out:

- **Daylight saving.** A two-hour job starting 00:30 on the spring-forward morning
  ends at 03:30 on the wall clock and 02:30 on the stopwatch; on the autumn-back
  morning the same job ends at 01:30 on the wall clock. Both still bill two hours of
  a technician's time. The workshop sells the stopwatch, not the clock.
- **Property-based interval laws.** `time-slot.property.spec.ts` asserts over
  thousands of generated slots that overlap is symmetric, adjacency never overlaps,
  containment implies overlap and is transitive, and extending a slot never moves
  its start. The failure mode of interval code is a silent off-by-one, which
  example tests only catch at the boundaries someone thought of.

The suite was checked against a deliberate regression: changing `overlaps()` from
`<` to `<=` — the classic half-open mistake, which would reject every back-to-back
booking in the workshop — turns three tests red, one of them the property test.
A green suite here means something.
