# Unified Service Scheduler

Keyloop technical assessment — **Scenario A (Ownership domain)**, backend implementation.

[![CI](https://github.com/minhnguyennhatdev/kl-test/actions/workflows/ci.yml/badge.svg)](https://github.com/minhnguyennhatdev/kl-test/actions/workflows/ci.yml)

A dealership service department books appointments against two scarce resources at
once: a **service bay** and a **qualified technician**, both free for the entire
duration of the job. This service replaces the paper diary with constraints a
computer enforces.

> **The one idea this project is built around**
>
> A booking is not "write a row after checking". Checking and then writing is a
> check-then-act race: two concurrent requests for the last slot both pass the
> check and both book it. Here the invariant lives in the schema as PostgreSQL
> exclusion constraints, so a double-booked technician or bay is
> *unrepresentable* — from any code path, any replica, any future bug.
> See [ADR 0002](docs/adr/0002-exclusion-constraints.md).

## What is here

Complete and running: the schema and its two exclusion constraints, a pure
domain layer, the booking write path with idempotency and candidate retry,
advisory availability in a fixed number of queries, reschedule and cancel, 409s
that carry alternatives, correlation ids, Prometheus metrics, an OpenAPI document
generated from the schemas that validate requests, a demo client and a committed
concurrency proof.

**243 tests**, all passing: 160 unit and property tests in about 400ms with no
Docker, and 83 integration and concurrency tests against a real PostgreSQL.
Lint and `tsc --noEmit` are clean.
The badge is [`.github/workflows/ci.yml`](.github/workflows/ci.yml): it runs all
four on every push and pull request, in that order, on the Node version in
`.nvmrc`; the integration job brings up its own PostgreSQL through Testcontainers
rather than a service container, so it is the same database the suite uses
locally.

Not built, and said so rather than left to be found: [Known
limitations](#known-limitations). The design document is
[`docs/system-design.md`](docs/system-design.md); the plan it was built to,
including the 36-scenario test matrix and the cut lines, is
[`docs/build-plan.md`](docs/build-plan.md).

Every one of those scenarios, the test that proves it, and captured transcripts
of the headline ones running over HTTP:
[`docs/scenarios.md`](docs/scenarios.md). It also records the bug that writing it
exposed — an idempotent retry that was refused whenever the original booking had
taken the last technician and bay — and the two tests that now hold it down.

## Quick start

```bash
docker compose up --build
```

That starts PostgreSQL, runs migrations to completion, seeds a demo dealership and
then starts the API. Nothing else is required.

```bash
curl http://localhost:3000/healthz   # liveness
curl http://localhost:3000/readyz    # readiness: database reachable, schema current
```

> PostgreSQL is published on host port **5433**, not 5432, because a PostgreSQL
> installed on the machine usually owns 5432 and `localhost` would resolve to that
> one instead of the container. Override with `POSTGRES_HOST_PORT`.

## Local development

Requires **Node 24** (`.nvmrc`) and Docker.

```bash
nvm use && npm install
docker compose up -d postgres
cp .env.example .env
npm run db:migrate && npm run db:seed
npm run start:dev
```

| Command | What it does |
|---|---|
| `npm test` | Unit and property tests. Pure domain only — no Docker, runs in milliseconds. |
| `npm run test:int` | Integration and concurrency tests against a real PostgreSQL via Testcontainers. |
| `npm run lint` | oxlint, type-aware. |
| `npm run build` | Compile to `dist/`. |
| `npm run db:migrate` | Apply pending migrations. Forward-only, advisory-locked. |
| `npm run db:seed` | One dealership, 4 bays, 5 technicians, 6 service types, 60 days of shifts. |

The application **never migrates itself**. `/readyz` reporting pending migrations
is only meaningful if a replica cannot silently fix them on the way up, so Compose
runs migrations as a one-shot service that must complete before the API starts.

## Layout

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
[ADR 0001](docs/adr/0001-layering.md) records what was adopted, what was adapted
for this stack, and why.

## The invariant, proved without application code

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

## The rules, and why they are pure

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

## The API

```
GET   /api/v1/dealerships/{id}/availability   advisory; may be stale; paged
      ↳ full slots are listed at capacity 0, not dropped
POST  /api/v1/appointments                    Idempotency-Key required
GET   /api/v1/appointments                    window, status, technician, vehicle; paged
GET   /api/v1/appointments/{id}
PATCH /api/v1/appointments/{id}               reschedule
POST  /api/v1/appointments/{id}/cancellation  retry-safe
GET   /healthz   /readyz                      outside the prefix, for orchestrator probes
```

Both lists take `limit` and `offset` and answer with a `page` object carrying
`limit`, `offset` and `total`. The total describes the filter rather than the
page, so a client can tell a short day from a short page — and it is still
reported when the offset lands past the end.

Worked examples, including every failure shape, are in
[`requests.http`](requests.http).

A booking request names a **vehicle, a service type, a dealership and a time** —
exactly what the scenario asks for, and deliberately not a technician or a bay.
The system assigns those, least-loaded first, so one technician does not absorb
every job while another idles. `preferredTechnicianId` reorders the candidates and
never makes an unqualified or busy one eligible.

### Reading is advisory, writing is authoritative

`GET /availability` answers with the workshop's own grid — starts anchored to
opening time, not to the caller's clock — annotated with how many technicians and
bays are still free, so a service advisor can see whether a slot has one unit of
capacity left or four. A full slot stays on the grid at capacity 0 rather than
disappearing, because "ten o'clock is taken" and "we do not work at ten" are
different answers to the same question and an advisor on the phone needs to tell
them apart. An empty grid means the dealership cannot do that job at all. It is explicitly allowed to be stale: two advisors reading
the same slot are both told it is free, and one of them loses at the write. That
split is the central architectural idea
([ADR 0003](docs/adr/0003-advisory-reads-authoritative-writes.md)).

Answering costs a **fixed number of queries whatever the window**. The naive read
path asks the database once per candidate start, which for a fortnight at
half-hour granularity is several hundred round trips; this fetches every shift,
booking and blackout touching the window once and subtracts them in memory. A test
asserts the count for a week equals the count for an hour.

A `409` carries the three nearest bookable starts, so the advisor can offer them
while the customer is still on the phone:

```json
{ "type": "no-qualified-technician", "status": 409,
  "qualifiedTechnicians": 1,
  "alternatives": [ { "startsAt": "2026-11-30T08:00:00.000Z", "capacity": 1 }, … ] }
```

### Seeing it work

`docker compose up --build`, then:

| | |
|---|---|
| <http://localhost:3000/harness> | A deliberately plain client — browse, book, watch a conflict, cancel. Served by the API, so no build step and no CORS. Open two tabs and book the same slot in both. |
| <http://localhost:3000/openapi.json> | The contract, generated from the schemas that validate requests. |
| `npm run race` | The committed concurrency proof. |

```
  24 simultaneous bookings for 2026-11-27T11:00:00.000Z
  availability says capacity is 4

  201 booked    4
  409 refused   20
                  20 × no-bay-available
  wall clock    645 ms

  PASSED
    - winners matched the advertised capacity exactly
    - the database holds no double-booked technician or bay
    - 20 losers were told why, in machine-readable form
```

It asks the **database** whether anything is double-booked, not the service that
just wrote to it, and exits non-zero if the answer is wrong — so it is a test you
can re-run, not a demo that was rehearsed. It found three real bugs while this was
being built.

### Moving and cancelling

A reschedule is a single `UPDATE` — the appointment keeps its id, so a booking
reference already given to a customer stays valid — and it never collides with the
slot it is vacating, because Postgres checks an exclusion constraint against other
rows only. Cancelling is idempotent: it asks for a *state*, so a retried
cancellation answers with the same appointment rather than a `409`, while
cancelling a `COMPLETED` job is still refused.
[ADR 0005](docs/adr/0005-moving-an-appointment.md) covers both, and why a `40P01`
deadlock is retried as a lost race instead of becoming a `500`.

Failures are RFC 9457 problem+json with a stable `type` slug, because a booking
client has to tell these apart without reading English:

| `type` | Status | Means |
|---|---|---|
| `no-skilled-technician` · `no-capable-bay` | 422 | This dealership can never do this job. Stop asking. |
| `no-qualified-technician` · `no-bay-available` | 409 | It could, but not then. Try another slot. |
| `slot-unavailable` | 409 | Someone booked it between the read and the write. |
| `outside-opening-hours` · `lead-time-violation` | 422 | The calendar says no. |
| `idempotency-key-reused` | 422 | That key was used for a different request. |
| `illegal-status-transition` | 409 | You cannot move or cancel it from the state it is in. |
| `appointment-not-found` | 404 | No such appointment **here** — the same answer another dealership's would get. |
| `availability-window-too-wide` | 422 | Ask for a fortnight, not a year. |

The split that matters is 422 against 409: one is permanent, the other is worth
retrying. A client that cannot tell them apart either gives up too early or
retries forever.

## Running it

Logs are Pino JSON to stdout. Every line emitted while handling a request carries
its `correlationId` and `dealershipId` — through `AsyncLocalStorage`, so no call
site has to pass one — and customer name, email and phone are redacted once at the
root logger rather than at each call site. The id is accepted from the caller,
echoed in `x-correlation-id` and repeated in every problem+json body, so a failing
cURL ties straight to its log lines.

`GET /metrics` serves Prometheus. RED on every route, labelled with the route
*pattern* rather than the URL — an appointment id in a label is one time series per
booking, which is how instrumentation takes out its own monitoring — plus the
numbers someone on call would page on:

| Metric | What a change in it means |
|---|---|
| `booking_conflicts_total{reason}` | `slot-unavailable` climbing means availability is going stale; `no-bay-available` means one resource is hot. Different pages. |
| `appointments_created_total{service_type}` | the business number. |
| `availability_search_duration_seconds` | the read path, the one customers feel. |
| `bay_utilisation_ratio{dealership}` | sold bay-minutes over sellable bay-minutes, per dealership, computed in *its* time zone. |

`/healthz` has no dependencies — restarting the container cannot fix PostgreSQL.
`/readyz` reports the connection *and pending migrations*, which is only
meaningful because the application never migrates itself: a replica ahead of the
schema refuses traffic instead of failing bookings.

Request flow end to end: [`docs/system-design.md`](docs/system-design.md).

## Known limitations

Named here rather than left to be discovered.

| | |
|---|---|
| **B5 — greedy assignment** | Candidate pairs are tried in order and the list is capped (`BOOKING_MAX_CANDIDATE_PAIRS`, default 8). A feasible pair beyond the cap is never reached, so a heavily contended slot can be refused while an assignment existed. A test in `tests/modules/appointment/lifecycle.int-spec.ts` demonstrates it rather than hiding it. The fix is a matching pass over the whole candidate set — worth doing, not worth doing silently. |
| **D4 — overrun cascade** | A job that runs long does not push the rest of the day. Out of scope, and genuinely hard: it is a re-planning problem, not a booking one. |
| **Outbox relay** | Events are written transactionally; nothing publishes them yet. The table is the seam. |
| **F1 — bulk reassignment** | A technician calling in sick is modelled as a blackout, which makes new bookings avoid them. Moving their existing appointments is not implemented. |
| **Auth** | A header principal carries the dealership scope (ASM-13). The OIDC seam exists; it is not wired. |
| **Tracing** | No OpenTelemetry. Deliberately cut, with the reasoning in [ADR 0006](docs/adr/0006-generated-contract-and-cut-tracing.md); the seam is one interceptor. |
| **Idempotency-key retention** | Keys accumulate. A cleanup job is noted, not written. |

## Technology choices

| Choice | Why |
|---|---|
| **NestJS 12 / TypeScript, ESM** | Matches Keyloop's stated Node + TypeScript stack. DI makes the port/adapter boundaries real rather than aspirational. |
| **`NodeAdapter`** (`@nestjs/platform-node`) | The fastest of the three Nest HTTP adapters and the default from v13. |
| **PostgreSQL 16** | `tstzrange` + `btree_gist` exclusion constraints make the core invariant declarative. **This is the reason for the database choice**, not a default: MySQL has no exclusion constraints, and a document store has no cross-document invariant. |
| **TypeORM** (`@nestjs/typeorm`), schema in SQL | The first-party Nest integration. Entities in `src/databases/postgres/entities.ts` map the tables for plain lookups and writes; the schema itself stays in hand-written `migrations/*.sql` with `synchronize` off, because TypeORM cannot express `tstzrange` operators or `EXCLUDE` constraints, which are precisely what this system is built on. Every query goes through the query builder or the entity manager. Range and array operators (`&&`, `@>`) are written as expressions inside `where`, with named parameters; each candidate attempt is a nested `transaction()`, which TypeORM runs as a `SAVEPOINT`. The only raw statement is `SET LOCAL lock_timeout`, which TypeORM has no API for. |
| **Zod** | One schema for runtime validation, TypeScript types and the eventual OpenAPI document, via Nest's `StandardSchemaValidationPipe`. |
| **Luxon** | Opening hours are dealership-local wall-clock times; instants are UTC. Durations are added in absolute time, so a two-hour job across a DST boundary occupies two real hours. |
| **Vitest + Testcontainers** | The invariant under test *is* a PostgreSQL feature. An in-memory fake or a mocked repository would assert nothing. |
| **Pino and Prometheus** | Self-hosted and vendor-neutral; the scaffold's hosted telemetry module was removed deliberately. OpenTelemetry was planned and [cut](docs/adr/0006-generated-contract-and-cut-tracing.md): for one service and one database, a correlation id answers the same questions at a tenth of the weight. |
| **OpenAPI from Zod, not `@nestjs/swagger`** | The first-party package builds the document from `@ApiProperty()` decorators on DTO classes, and this project has none — validation is Zod. It would mean a second description of every payload beside the real one. Generating from the live schemas makes a mismatch a compile error. |

## Assumptions

The brief is deliberately ambiguous and asks for assumptions to be documented.
All 18 are listed with the cost of reversing each one in
[`docs/system-design.md` §7](docs/system-design.md#7-ambiguities-and-assumptions).
The ones that shape the schema:

- a service occupies **one technician and one bay for its whole duration**;
- duration is a **fixed property of the service type**;
- a booking must fit inside **one opening window and one shift** — no multi-day jobs;
- **the system assigns** the technician and bay; the request names only vehicle,
  service type, dealership and desired time, exactly as the brief words it;
- a **vehicle is not checked for overlaps**: the brief constrains bookings by
  bay and technician only, so one car may have two jobs at once, or be shared by
  customers who book it separately;
- a **no-show keeps its slot**; only a cancellation releases it.

## AI Collaboration Narrative

How AI was used in each phase (user stories, system design, scenarios, plan,
execution, testing and docs), with what it produced, what was changed and how it
was checked: [`docs/ai-collaboration.md`](docs/ai-collaboration.md).

**Strategy.** The AI was directed as a design adversary before being used as a
code generator. It decomposed the scenario into 36 test scenarios and 18
ambiguities *before* any scaffolding existed, which is what moved the schema
invariant to the front of the build order instead of the end. The race is
invisible to sequential tests; finding it in design rather than in a demo is the
whole difference.

**Verification.** One rule governs acceptance: *no business rule is accepted until
a test exists that fails when that rule is removed.* Applied literally, and
spot-checked by mutation — changing `overlaps()` from `<` to `<=` turns three
tests red; adding a field to a request schema turns the contract drift guard red.
A test that passes with and without the rule is proving nothing.

**The three catches worth the most**, because each one overturned something that
looked right:

- **A twenty-line probe beat a confident argument.** I reasoned my way to a firm
  conclusion about MVCC — that rescheduling an appointment would collide with the
  slot it was vacating — and drafted a two-statement workaround for it. The real
  database was sitting right there. The probe took two minutes and said the
  opposite: an exclusion constraint is checked against *other* rows, so a
  reschedule is a plain `UPDATE` that keeps the appointment id. The workaround was
  deleted unwritten ([ADR 0005](docs/adr/0005-moving-an-appointment.md)).
- **152 green tests, and the first real HTTP request returned 400.** The
  validation schema used `z.uuid()` where Zod 4 wanted `z.guid()`, and every
  fixture had been written against the same wrong assumption. Tests written
  alongside the code inherit its blind spots; only traffic from outside found it.
- **The race script found three bugs the 226-test suite could not.**
  `scripts/race.ts` was built as a demo and was green on the invariant from the
  first run — and on every one of the 226 tests that existed at the time — but red
  on an assertion added almost as an afterthought: *winners
  must equal the capacity availability advertised.* That line exposed a candidate
  cap spent row-major on two technicians out of five, an idempotency key that
  committed as `IN_FLIGHT` when a booking gave up (so a client's own retry would
  be refused for ever), and a write path that queued on contention until the
  statement budget ran out. **My first fix for the last one made it worse** — 500s
  went from three to eight — because I shipped a theory instead of reading the
  log, which took ten seconds and named a cause I had not considered.

**Also caught, and cheaper:** a generated scaffold wired to a hosted telemetry
service; a compose file that would have started the API against an empty schema on
any clean machine; a test of mine that asserted contention while contending for
nothing; random fixture ids whose flakiness was hiding an intermittent 500; and a
harness that rendered an 08:00 Reading slot as 15:00, found by opening the page
rather than by any test.

**What the AI was genuinely better at:** migration boilerplate, fixtures, the
mechanical parts of the data layer (first the Kysely schema types, later the move to
TypeORM entities), Zod-to-OpenAPI plumbing.
**Where it needed direction:** anything that was a decision rather than a pattern —
bound inclusivity, which statuses release a slot, whether readiness should be
allowed to self-heal, and whether to wait or move on under contention.
