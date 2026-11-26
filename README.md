# Unified Service Scheduler

Keyloop technical assessment — **Scenario A (Ownership domain)**, backend implementation.

A dealership service department books appointments against two scarce resources at
once: a **service bay** and a **qualified technician**, both free for the entire
duration of the job. This service replaces the paper diary with constraints a
computer enforces.

> **The one idea this project is built around**
>
> A booking is not "write a row after checking". Checking and then writing is a
> check-then-act race: two concurrent requests for the last slot both pass the
> check and both book it. Here the invariant lives in the schema as PostgreSQL
> exclusion constraints, so a double-booked technician, bay or vehicle is
> *unrepresentable* — from any code path, any replica, any future bug.
> See [ADR 0002](docs/adr/0002-exclusion-constraints.md).

## Status

| Milestone | State |
|---|---|
| **M0 — rails** | ✅ Nest 12 on the Node adapter, config validation, structured logging, liveness/readiness, Docker Compose, CI, Vitest |
| **M1 — schema and the invariant** | ✅ Migrations, three exclusion constraints, seed data, 11 integration tests proving the invariant |
| M2 — pure domain layer | ⬜ interval algebra, opening hours, qualification, status machine |
| M3 — booking write path | ⬜ candidate resolution, `SAVEPOINT` retry, idempotency, problem+json |
| M4 — availability and lifecycle | ⬜ advisory reads, reschedule, cancel |
| M5 — observability, OpenAPI, harness, video | ⬜ |

Full plan, including the 36-scenario test matrix and the cut lines:
[`docs/build-plan.md`](docs/build-plan.md).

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
├── domain/          pure. no Nest decorators, no I/O, no clock. tested without Docker
├── application/     use cases. owns transactions and idempotency. no SQL, no HTTP
├── infrastructure/  Kysely repositories, migrator, system clock, outbox
├── api/             controllers, Zod schemas, problem+json mapping
├── platform/        config validation, logging, metrics, health
└── cli/             migrate and seed entrypoints (compiled, so they ship in the image)

migrations/          plain forward-only SQL. 0004 holds the invariant
test/
├── integration/     *.int-spec.ts — real PostgreSQL
└── support/         Testcontainers bootstrap and fixtures
docs/adr/            why, not what
```

## What M1 actually proves

`test/integration/appointment-constraints.int-spec.ts` contains **no application
code**. It asserts that the database by itself cannot hold a double-booked
workshop:

- back-to-back bookings (09:00–10:00 then 10:00–11:00) are **accepted** — ranges
  are half-open `[start, end)`, so adjacency is not overlap;
- overlapping bookings are rejected for the **technician**, the **bay** and the
  **vehicle** independently;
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
      Tests  11 passed (11)
```

## Technology choices

| Choice | Why |
|---|---|
| **NestJS 12 / TypeScript, ESM** | Matches Keyloop's stated Node + TypeScript stack. DI makes the port/adapter boundaries real rather than aspirational. |
| **`NodeAdapter`** (`@nestjs/platform-node`) | The fastest of the three Nest HTTP adapters and the default from v13. |
| **PostgreSQL 16** | `tstzrange` + `btree_gist` exclusion constraints make the core invariant declarative. **This is the reason for the database choice**, not a default: MySQL has no exclusion constraints, and a document store has no cross-document invariant. |
| **Kysely** over an ORM | The first-party Nest database integrations (TypeORM, Drizzle, Mongoose, Sequelize) were considered first. None models `tstzrange` or `EXCLUDE`, which is precisely what this system is built on, and all of them would have required raw SQL for the one query that matters. Kysely is a typed query builder with no magic over the statements, and clean `SAVEPOINT`/transaction control. |
| **Zod** | One schema for runtime validation, TypeScript types and the eventual OpenAPI document, via Nest's `StandardSchemaValidationPipe`. |
| **Luxon** | Opening hours are dealership-local wall-clock times; instants are UTC. Durations are added in absolute time, so a two-hour job across a DST boundary occupies two real hours. |
| **Vitest + Testcontainers** | The invariant under test *is* a PostgreSQL feature. An in-memory fake or a mocked repository would assert nothing. |
| **Pino, Prometheus, OpenTelemetry** | Self-hosted and vendor-neutral. The generated scaffold's hosted telemetry module was removed deliberately. |

## Assumptions

The brief is deliberately ambiguous and asks for assumptions to be documented.
All 18 are listed with their reversibility cost in
[`docs/build-plan.md`](docs/build-plan.md#1-assumption-register). The ones that
shape the schema:

- a service occupies **one technician and one bay for its whole duration**;
- duration is a **fixed property of the service type**;
- a booking must fit inside **one opening window and one shift** — no multi-day jobs;
- **the system assigns** the technician and bay; the request names only vehicle,
  service type, dealership and desired time, exactly as the brief words it;
- a **vehicle cannot be booked twice** at the same time, anywhere — not in the
  brief, but true in the domain;
- a **no-show keeps its slot**; only a cancellation releases it.

## AI Collaboration Narrative

Full dated log, written while building: [`docs/ai-collaboration.md`](docs/ai-collaboration.md).

**Strategy.** The AI was directed as a design adversary before being used as a code
generator. It decomposed the scenario into 36 concrete scenarios and 18
ambiguities *before* any scaffolding existed, which is what moved the schema
invariant to the front of the build order instead of the end.

**Verification.** One rule governs acceptance: no business rule is accepted until a
test exists that fails when that rule is removed. The invariant is proved against a
real PostgreSQL with no application code in the picture, so the test cannot pass for
the wrong reason.

**What was caught.** The generated scaffold arrived wired to a hosted telemetry
service — removed. A compose file that would have started the API against an empty
schema on any clean machine — corrected to a one-shot migration service. A test of
my own that asserted contention while contending for nothing — it failed, and the
failure was the point. Two environment faults (a host PostgreSQL shadowing the
container on port 5432, an npm dependency-resolution bug) that would each have been
misread as broken code.

**What the AI was genuinely better at:** migration boilerplate, fixtures, the
mechanical parts of the Kysely schema types. **Where it needed direction:** anything
that was a decision rather than a pattern — bound inclusivity, which statuses
release a slot, whether readiness should be allowed to self-heal.
