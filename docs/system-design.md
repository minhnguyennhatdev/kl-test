# System design: Unified Service Scheduler

This document traces how a request enters this repository, which code it passes
through, and what each layer does with it, down to the rows PostgreSQL writes.

Related documents:

- How to run it: [`README.md`](../README.md).
- What the brief leaves open, and the assumption this build takes for each item:
  [`build-plan.md` §1](build-plan.md#1-assumption-register).
- Why each decision went the way it did: the [ADRs](adr/).

---

## 1. Overview of the whole system

```
  harness page (/harness)   kl-test-ui (Next.js)   curl / scripts/race.ts
            │                        │                        │
            └────────────────────────┼────────────────────────┘
                                     ▼  HTTP, JSON
                    ┌─────────────────────────────────┐        Prometheus
                    │  this repository: a NestJS API  │◄────── scrapes /metrics
                    │  one process, stateless         │──────► Pino JSON to stdout
                    └────────────────┬────────────────┘
                                     ▼  TypeORM DataSource, raw SQL where ranges matter
                    ┌─────────────────────────────────┐
                    │  PostgreSQL 16 (btree_gist)     │
                    │  schema = migrations/*.sql      │
                    └─────────────────────────────────┘
```

The whole system rests on two ideas. The rest of this document is how the code
carries them out.

- **The booking invariant lives in the schema.** Three GiST `EXCLUDE`
  constraints make it impossible to store a double-booked technician, bay or
  vehicle ([ADR 0002](adr/0002-exclusion-constraints.md)). Application code
  never decides that a booking is legal. It picks good candidates and lets the
  database refuse the bad ones.
- **Reads are advisory and writes are authoritative**
  ([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). Availability may
  be stale. `POST /appointments` is the only answer that counts.

The API holds no state between requests, so instances can be added freely. Every
push to `main` runs lint, type checks, unit tests and integration tests, then
publishes an image to GHCR, which Flux deploys. Known limitations are listed in
the README.

---

## 2. Where the code lives

| Layer | Path | What it does | What it must not do |
|---|---|---|---|
| Bootstrap | `src/main.ts`, `src/configs/app.config.ts` | Creates the app on `NodeAdapter` and installs the middleware, prefix, pipe and filter | Contain business logic |
| Routes | `src/configs/route.config.ts` | Defines every path, as `ROUTER` | Be bypassed: controllers never carry a path literal |
| Cross-cutting | `src/commons/` | Correlation id, logger, metrics, clock, error filter, OpenAPI and harness | Know about appointments |
| Controllers | `src/modules/*/*.controller.ts` | Read headers, map the validated DTO to a command, choose the status code | Decide anything |
| Services | `src/modules/appointment/booking.service.ts`, `src/modules/availability/availability.service.ts`, `src/modules/reference/reference.service.ts` | Run the use case: scope check, load context, apply the domain rules, call the repository, translate the outcome | Write SQL |
| Domain | `src/commons/time/`, `src/modules/availability/domain/`, `src/modules/appointment/domain/` | Hold the pure rules: time slots and zones; opening hours and availability arithmetic; booking policy, status machine, qualification and assignment order | Use I/O, the clock or Nest decorators |
| Repositories | `src/modules/{appointment,availability,reference}/*.repository.ts` | Run SQL, own transactions and savepoints, translate SQLSTATEs | Apply business policy |
| Database | `src/databases/postgres/`, `migrations/*.sql` | Provide the connection, entities and range helpers; the schema enforces the invariant | — |

Booking lives in two feature modules, matching the two halves of
[ADR 0003](adr/0003-advisory-reads-authoritative-writes.md):

- **`availability`** is the advisory read side. It owns the dealership calendar
  (time zone, opening hours, turnaround buffer), service-type lookup, the slot
  grid and the nearest alternatives. It exports only `AvailabilityService`.
- **`appointment`** is the authoritative write side: book, reschedule, cancel and
  read. It imports `AvailabilityModule` and reaches dealerships, service types
  and alternatives through `AvailabilityService`.

The dependency runs one way. Nothing in `availability` imports from
`appointment`. Services are plain `@Injectable()` classes that receive their
dependencies by class ([ADR 0001](adr/0001-layering.md)):

```
AppointmentModule ─────────────────────────────── imports ──► AvailabilityModule
  AppointmentController ─► BookingService ─┬─► AvailabilityService ◄─ AvailabilityController
                                           │     ├─► AvailabilityRepository
                                           │     ├─► ClockService
                                           │     └─► MetricsService
                                           ├─► AppointmentRepository
                                           ├─► ClockService
                                           └─► MetricsService

ReferenceModule
  ReferenceController ─► ReferenceService ─► ReferenceRepository
```

---

## 3. What every request goes through

These steps are in the order Nest runs them. All of them are registered in
`configs/app.config.ts`, except the interceptor, which `MetricsModule`
registers as `APP_INTERCEPTOR`.

1. **`correlationMiddleware`** reads `x-correlation-id`, or generates a UUID if
   there is none. It also reads `x-dealership-id`. Both go into
   `AsyncLocalStorage`, so every log line written while handling the request
   carries them, without a logger being passed through every function. The id is
   echoed back in the response header.
2. **Global prefix.** Business routes live under `/api/v1`. The routes `/healthz`,
   `/readyz`, `/metrics`, `/openapi.json` and `/harness` stay outside the prefix.
3. **`HttpMetricsInterceptor`** times the request and records
   `http_request_duration_seconds`. The route label is the route *pattern*, never
   an id.
4. **`StandardSchemaValidationPipe`** checks every `@Body`, `@Query` and `@Param`
   that declares a Zod schema in `dtos/`. A failure is a `400` that lists every
   problem at once. The same schemas generate `/openapi.json`, so the contract and
   the validation cannot drift apart.
5. **The controller** turns the DTO into a command: ISO strings become `Date`s,
   and headers become `principalDealershipId` and `idempotencyKey`. Then it calls
   one service method.
6. **The service or repository** either returns a view or throws a `DomainError`
   with a stable code.
7. **`DomainExceptionFilter`** turns any failure into RFC 9457 problem+json:
   - `type` is the error code.
   - `status` comes from `DOMAIN_ERROR_STATUS` in `commons/constants/exception.ts`.
   - `correlationId` comes from the request context.

   Anything that is not a `DomainError` or an `HttpException` becomes a 500 and
   is logged with its stack.

**Authentication** is the `x-dealership-id` header. It is a stub for the
dealership scope a real identity provider would supply. Every service compares
it with the dealership the request targets and answers `403
dealership-scope-violation` on a mismatch.

---

## 4. Routes and the code they reach

| Route | Controller → service | Repository work |
|---|---|---|
| `GET /api/v1/reference` | `ReferenceController.load` → `ReferenceService.load` | Without a header: the list of dealerships. With one: that dealership, its service types, and its vehicles (`search`, `limit`). |
| `GET /api/v1/dealerships/:id/availability` | `AvailabilityController.search` → `AvailabilityService.search` | `AvailabilityRepository.loadServiceContext`, then `loadCalendars`. See §6. |
| `POST /api/v1/appointments` | `AppointmentController.book` → `BookingService.book` | `AvailabilityService.serviceContext` and `AppointmentRepository.loadVehicleOwner`, then `findCandidates` and `createAppointment`, possibly several times. See §5. |
| `PATCH /api/v1/appointments/:id` | `AppointmentController.reschedule` → `BookingService.reschedule` | `loadAppointment` and `AvailabilityService.dealershipCalendar`, then `findCandidates` and `reschedule`. See §7. |
| `POST /api/v1/appointments/:id/cancellation` | `AppointmentController.cancel` → `BookingService.cancel` | `loadAppointment`, then `cancel`. See §7. |
| `GET /api/v1/appointments` | `AppointmentController.list` → `BookingService.list` | `listViews`, filtered by window, status, technician and VIN. |
| `GET /api/v1/appointments/:id` | `AppointmentController.findOne` → `BookingService.findById` | `findView` |

---

## 5. Booking: `POST /appointments`

This is the flow the system is built around. The service and the repository
split it cleanly:

- **The service plans.** It works out what to try, in what order.
- **The repository commits.** It tries the plan inside one transaction and
  reports what the database said.

### 5.1 In the controller

The controller rejects a request without an `Idempotency-Key` header
(`400 idempotency-key-required`). It then builds a `BookAppointmentCommand`
containing the dealership, VIN, service type code, desired start, an optional
preferred technician and optional notes. It does **not** accept a technician or
bay to book: the system assigns both.

### 5.2 In `BookingService.book`

```
book(command)
 │
 ├─ scope check ─────────────────────────────── 403 dealership-scope-violation
 ├─ in parallel:
 │    availability.serviceContext ────────────── 404 dealership-not-found
 │      dealership + opening schedule,           422 service-not-offered
 │      service type
 │    repository.loadVehicleOwner ────────────── 404 vehicle-not-found
 │      vehicle + customer, this dealership only
 │
 └─ recordingRefusals( loop attempt = 1 … BOOKING_PLAN_ATTEMPTS )
      │
      ├─ planSlot ─────────────────────────────── pure domain, then one read
      │    assertWithinBookingWindow(start, clock.now())   422 start-in-the-past,
      │                                                     lead-time-violation,
      │                                                     beyond-booking-horizon
      │    serviceSlotFor   → [start, start + duration)     what the customer is told
      │    blockingSlotFor  → service + turnaround buffer   what resources are held for
      │    assertSingleCalendarDay (dealership zone)        422 service-spans-multiple-days
      │    assertWithinOpeningHours                         422 outside-opening-hours
      │    repository.findCandidates ─── 2 queries: qualified technicians, capable bays,
      │                                  each with `available` and that day's load
      │    assertSomethingCouldWork                         422 no-skilled-technician / no-capable-bay
      │                                                     409 no-qualified-technician / no-bay-available
      │    orderCandidates(LEAST_LOADED, preferred first)
      │    candidatePairs(…, BOOKING_MAX_CANDIDATE_PAIRS)
      │
      └─ repository.createAppointment(plan, key, sha256 fingerprint) ─── §5.3
           created   → metrics.appointmentCreated → 201
           replayed  → 200, the original body
           exhausted → re-plan, because the candidate list was stale;
                       after the last attempt: 409 slot-unavailable
```

`recordingRefusals` wraps the whole loop. When it catches a `DomainError`, it
does two things:

1. It records `booking_conflicts_total{reason}`.
2. If the code means "not then" (`no-qualified-technician`, `no-bay-available` or
   `slot-unavailable`), it calls `AvailabilityService.nearest` and attaches up to
   `AVAILABILITY_ALTERNATIVES` bookable starts to the 409. If that lookup fails,
   the original error is returned unchanged.

`vehicle-already-booked` deliberately gets no alternatives: availability tracks
technicians and bays, not where the car already is, so a suggestion could fail
for the same reason.

The request's time is checked against `ClockService.now()`, never against
`new Date()`. Tests replace the clock with `FixedClock`, which keeps lead time,
horizon and daylight-saving behaviour deterministic.

### 5.3 In `AppointmentRepository.createAppointment`: one transaction

```
BEGIN
  SET LOCAL lock_timeout = BOOKING_LOCK_TIMEOUT_MS

  INSERT INTO idempotency_key (key, request_fingerprint)
  VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING key
    └─ not claimed → replay():  fingerprint differs  → 422 idempotency-key-reused
                                still IN_FLIGHT      → 409 idempotent-request-in-flight
                                COMPLETED            → return stored body   (→ 200)

  for each candidate pair (technician, bay):
      SAVEPOINT candidate_attempt
      INSERT INTO appointment (…, technician_id, service_bay_id, slot)
        ok                          → RELEASE SAVEPOINT, stop
        23P01 on vehicle constraint → ROLLBACK TO SAVEPOINT → 409 vehicle-already-booked
        23P01 (technician or bay)   → ROLLBACK TO SAVEPOINT, next pair
        55P03 lock_not_available    → ROLLBACK TO SAVEPOINT, next pair
  no pair landed → throw, which rolls back and releases the key → "exhausted"

  INSERT INTO appointment_event (APPOINTMENT_CONFIRMED)
  INSERT INTO outbox (topic 'appointment.confirmed')
  SELECT the appointment view
  UPDATE idempotency_key SET state = 'COMPLETED', response_body = view
COMMIT
```

`retryingLostRaces` wraps the whole transaction:

- **`40P01` (deadlock).** Postgres has already discarded the work, so the whole
  transaction is retried up to 3 times with a little jitter.
- **`57014` (statement timeout).** The time budget went on waiting for a
  contended slot. This is reported as "exhausted", which reaches the caller as a
  409 and never as a 500.

Each design choice here closes a specific failure:

| Choice | Without it |
|---|---|
| A `SAVEPOINT` around each attempt | The first `23P01` aborts the transaction, and the next pair fails with `25P02` while capacity sits free. |
| A short `lock_timeout` | An insert waits for one contended technician while others are free. `55P03` turns the wait into "try the next pair". |
| The key claimed **inside** the booking transaction | A rolled-back booking would keep its key, and the caller's own legitimate retry would be refused for ever ([ADR 0004](adr/0004-idempotent-booking.md)). |
| Throwing, rather than returning, when pairs run out | Returning would commit the claimed key along with nothing else. |
| Writing the event and the outbox row in the same transaction | An event could be published for a booking that rolled back. |

> **Known gap on this branch.** The key is first read inside the transaction,
> *after* `planSlot` has run. If the original booking took the last free pair,
> the retry is refused by `assertSomethingCouldWork` before it reaches the
> replay, so a double-click on a fully booked specialist job gets a 409 instead
> of the original booking. Remote `main` already reads the key before planning.
> That change has to be ported into the TypeORM repository when the branches
> are merged.

---

## 6. Availability: `GET /dealerships/:id/availability`

```
AvailabilityService.search(query)            ── timed: availability_search_duration_seconds
 ├─ scope check ─────────────────────────── 403
 ├─ calendars.loadServiceContext             dealership, schedule, service type
 ├─ boundedWindow(from, to)                  to > from, otherwise 422 invalid-time-slot
 │                                           ≤ AVAILABILITY_MAX_WINDOW_DAYS, otherwise 422
 │                                           clipped to the booking horizon
 ├─ calendars.loadCalendars(window + duration + buffer)
 │     5 queries, whatever the window's size:
 │     qualified technician ids · capable bay ids ·
 │     their shifts · their appointments (not CANCELLED) · their blackouts
 └─ domain computeAvailability               in memory, no I/O
       for each local date → each opening window → each step (granularity):
         skip if before now + lead time, or if the job would overrun the window
         blocking = service + buffer
         count technicians free for blocking   (on shift, not booked, not blacked out)
         count bays free for blocking
         keep the start if both counts > 0; capacity = min(technicians, bays)
```

Three properties follow from this shape:

- **The query count is fixed.** An hour and a fortnight cost the same number of
  round trips. A test asserts it.
- **Starts are anchored to opening time**, so the candidate times are 08:00,
  08:30 and so on, the times an advisor says out loud.
- **The read uses the same clock and the same horizon as the write**, so the grid
  never offers a start that `book()` would refuse outright. It can still offer
  one that someone else books first. That case is the 409 in §5.

`AvailabilityService.nearest` runs the same computation over a window from one
day before the desired time to `AVAILABILITY_ALTERNATIVE_HORIZON_DAYS` after it.
It returns the closest starts that still have capacity, and the booking path
uses those as the 409's alternatives.

---

## 7. Reschedule and cancel

**Reschedule (`PATCH`)**

1. `loadAppointment` checks that the appointment belongs to the caller's
   dealership. It must be `CONFIRMED`; otherwise the answer is `409
   illegal-status-transition`. The dealership calendar then comes from
   `AvailabilityService.dealershipCalendar`.
2. The service runs the same `planSlot` as a booking, with
   `excludeAppointmentId`, so the appointment's own current slot does not count
   against it.
3. The repository runs the same savepoint loop, but each attempt is an `UPDATE`
   of the same row rather than an `INSERT`. The appointment keeps its id, its
   audit trail and the reference the customer was given
   ([ADR 0005](adr/0005-moving-an-appointment.md)).

   An exclusion constraint compares a row only with *other* rows, so a move
   never collides with the slot it is vacating.
4. The transaction writes `APPOINTMENT_RESCHEDULED` plus an outbox row, and the
   response includes `movedFrom`.

**Cancel (`POST …/cancellation`)**

1. If the appointment is already `CANCELLED`, the current view is returned with
   status 200. A retry looks identical to the first call.
2. Otherwise `assertTransition` checks the status machine, and one transaction
   sets `status = 'CANCELLED'` and writes `APPOINTMENT_CANCELLED` plus an outbox
   row.

There is no separate code path that frees the slot. The exclusion constraints
carry `WHERE (status <> 'CANCELLED')`, so the row stops conflicting the moment
the cancellation commits.

`NO_SHOW` is deliberately absent from that predicate, so a no-show keeps holding
its slot.

---

## 8. What PostgreSQL enforces

The write paths above are only safe because of these definitions in the schema
(`migrations/0004_appointments.sql`):

```sql
slot tstzrange NOT NULL,              -- service range + turnaround buffer
CHECK (lower_inc(slot) AND NOT upper_inc(slot)),         -- half-open [start, end)
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED'),
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED'),
EXCLUDE USING gist (vehicle_id     WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

These constraints have these effects:

- **Half-open ranges** mean that 09:00–10:00 and 10:00–11:00 are adjacent, not
  overlapping.
- **The turnaround buffer** is part of `slot`, so the same constraint enforces
  it. There is no second check that someone could forget.
- **The vehicle constraint** spans dealerships, because the VIN is globally
  unique.

Each request writes to these tables:

| Request | Tables written, in one transaction |
|---|---|
| Book | `idempotency_key`, `appointment`, `appointment_event`, `outbox` |
| Reschedule | `appointment` (update), `appointment_event`, `outbox` |
| Cancel | `appointment` (status), `appointment_event`, `outbox` |
| Everything else | none (read only) |

Nothing reads the `outbox` table yet. It is where a future relay to
notifications would start.

---

## 9. What a request leaves behind

| Signal | Where | What it tells you |
|---|---|---|
| `x-correlation-id` | Response header and every problem+json body | The key for finding the request's log lines |
| Pino JSON log lines | stdout | Every line carries `correlationId` and `dealershipId`; customer name, email and phone are redacted at the root logger |
| `http_request_duration_seconds{route,method,status}` | `/metrics` | Rate, errors and latency per route |
| `appointments_created_total{service_type}` | `/metrics` | The number the business cares about |
| `booking_conflicts_total{reason}` | `/metrics` | Refusals by `type`. A rise in one reason points to a different problem than a rise in another. |
| `availability_search_duration_seconds` | `/metrics` | The read path, which is the one users feel |
| `bay_utilisation_ratio{dealership}` | `/metrics` | Booked bay-minutes over available bay-minutes, for the dealership's local day |
| `/healthz` | — | Whether the process is alive. It has no dependencies. |
| `/readyz` | — | Whether the database is reachable and no migrations are pending. The app never migrates itself, so this answer means something. |

---

## 10. Settings that change the flow

All settings are read once in `configs/configuration.ts` and validated with Zod
at startup.

| Variable | Default | Where it acts |
|---|---|---|
| `BOOKING_MIN_LEAD_MINUTES` | 120 | `assertWithinBookingWindow`, and the earliest start in availability |
| `BOOKING_HORIZON_DAYS` | 90 | Same, plus clipping of the availability window |
| `BOOKING_MAX_CANDIDATE_PAIRS` | 8 | `candidatePairs`. This cap is the cause of the B5 limitation. |
| `BOOKING_LOCK_TIMEOUT_MS` | 500 | `SET LOCAL lock_timeout` in each write transaction |
| `BOOKING_PLAN_ATTEMPTS` | 3 | Re-plans in `book()` before answering `slot-unavailable` |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 5000 | The budget behind `57014` |
| `AVAILABILITY_GRANULARITY_MINUTES` | 30 | Step between candidate starts |
| `AVAILABILITY_MAX_WINDOW_DAYS` | 14 | Widest window a search may ask for |
| `AVAILABILITY_ALTERNATIVES` | 3 | Alternatives attached to a 409 |
| `AVAILABILITY_ALTERNATIVE_HORIZON_DAYS` | 3 | How far ahead `nearest` looks |

`scripts/race.ts` measures any change to the booking settings: it fires *N*
simultaneous bookings at one slot and checks the result against the database.
