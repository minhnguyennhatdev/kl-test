# Unified Service Scheduler

Keyloop technical assessment — **Scenario A**, backend.
[![CI](https://github.com/minhnguyennhatdev/kl-test/actions/workflows/ci.yml/badge.svg)](https://github.com/minhnguyennhatdev/kl-test/actions/workflows/ci.yml)

Books a service appointment that needs a **bay** and a **qualified technician**
for the whole job. A double booking is impossible: PostgreSQL refuses to store one.

| Doc | What is in it |
|---|---|
| [System design](docs/system-design.md) | Architecture, modules, tables, data flow, technologies, observability, assumptions, code layout |
| [User stories](docs/user-stories.md) | The brief as stories, with acceptance criteria |
| [Scenarios](docs/scenarios.md) | Every scenario, the test that proves it, captured output |
| [Build plan](docs/build-plan.md) | The plan, test matrix and cut lines |
| [AI collaboration](docs/ai-collaboration.md) | How AI helped in each phase, and what was checked |
| [ADRs](docs/adr/) | Why each decision went the way it did |
| [OpenAPI](docs/api/openapi.json) | The API contract, generated from the request schemas |
| [`requests.http`](requests.http) | Ready-to-send example requests, failures included |
| [UI](https://github.com/minhnguyennhatdev/kl-test-ui) | The Next.js client, in its own repository |

## Quick start

```bash
docker compose up --build
```

Starts PostgreSQL, migrates, seeds a demo dealership, then the API.

| Open | For |
|---|---|
| <http://localhost:3000/harness> | Plain demo client: browse, book, cancel |
| <http://localhost:3000/openapi.json> | The API contract |
| <http://localhost:3000/metrics> | Prometheus metrics |
| <http://localhost:3000/readyz> | Database reachable, schema current |

```bash
npm install && cp .env.example .env
npm run race      # 12 bookings at one slot, at the same moment
```

### Develop and test

Node 24 (`.nvmrc`) and Docker.

```bash
npm install
docker compose up -d postgres
cp .env.example .env
npm run db:migrate && npm run db:seed
npm run start:dev
```

| Command | Runs |
|---|---|
| `npm test` | 160 unit and property tests, no Docker, under a second |
| `npm run test:int` | Integration and concurrency tests on a real PostgreSQL (Testcontainers) |
| `npm run lint` | oxlint, type-aware |
| `npm run race` | The concurrency proof, against the running stack |

## System design

```mermaid
flowchart LR
  C["Clients<br/>kl-test-ui · harness · race script"] --> P["Request pipeline<br/>correlation id · Zod · metrics · problem+json"]
  P --> REF["reference<br/>dealerships, services, vehicles"]
  P --> AV["availability<br/>read side: advisory"]
  P --> AP["appointment<br/>write side: authoritative"]
  AP -- "AvailabilityService" --> AV
  REF --> DB[("PostgreSQL")]
  AV --> DB
  AP --> DB
  DB --- X["EXCLUDE technician + slot<br/>EXCLUDE bay + slot"]
```

- **Reads are advisory.** Availability may be stale. Two advisors can both see a slot as free.
- **Writes decide.** Two GiST `EXCLUDE` constraints on a half-open `[start, end)` range refuse any overlap for a technician or a bay, whichever code path writes.

### One booking

```mermaid
flowchart TD
  A["POST /appointments<br/>vehicle · service · dealership · time"] --> B{"Can this ever work?"}
  B -- no --> E["404 / 422<br/>no alternatives"]
  B -- yes --> F{"Technician + bay free now?"}
  F -- no --> G["409<br/>+ 3 nearest free times"]
  F -- yes --> H["INSERT appointment"]
  H -- "EXCLUDE refuses (someone was faster)" --> I["SAVEPOINT rollback<br/>try the next pair"]
  I --> H
  I -- "none left" --> G
  H -- ok --> J["201 Created"]
```

The system picks the technician and bay, least-loaded first. More:
[system design §3](docs/system-design.md#3-data-flow).

## API

All under `/api/v1`. Every error is RFC 9457 problem+json with a stable `type`.

| Method | Path | Does |
|---|---|---|
| `GET` | `/reference` | Dealerships, service types, vehicles (`?search=`) |
| `GET` | `/dealerships/{id}/availability` | Free starts with capacity; full ones at capacity 0; paged |
| `POST` | `/appointments` | Book. **`Idempotency-Key` header required** |
| `GET` | `/appointments` | List by window, status, technician, vehicle; paged |
| `GET` | `/appointments/{id}` | One appointment |
| `PATCH` | `/appointments/{id}` | Reschedule; keeps the id |
| `POST` | `/appointments/{id}/cancellation` | Cancel; safe to retry |

```bash
curl -X POST localhost:3000/api/v1/appointments \
  -H 'content-type: application/json' \
  -H 'x-dealership-id: 11111111-1111-1111-1111-111111111111' \
  -H "idempotency-key: $(uuidgen)" \
  -d '{"dealershipId":"11111111-1111-1111-1111-111111111111",
       "vehicleId":"51111111-0000-0000-0000-000000000001",
       "serviceTypeCode":"INTERIM_SERVICE",
       "desiredStart":"2026-12-03T09:00:00Z"}'
```

| Status | `type` | Means |
|---|---|---|
| 409 | `no-qualified-technician` · `no-bay-available` · `slot-unavailable` | Not then. Comes with `alternatives` |
| 422 | `service-not-offered` · `no-skilled-technician` · `no-capable-bay` · `outside-opening-hours` · `lead-time-violation` | Never. Don't retry |
| 404 | `vehicle-not-found` · `appointment-not-found` | Not here |
| 400 / 409 / 422 | `idempotency-key-*` | See below |

## Idempotency-Key

A double click or a timeout retry must not book twice. The key is a row in
`idempotency_key`, **claimed inside the booking transaction**.

```mermaid
flowchart TD
  R["POST /appointments<br/>Idempotency-Key: k"] --> K{"k sent?"}
  K -- no --> E400["400 idempotency-key-required"]
  K -- yes --> Q{"k stored already?<br/>(plain read)"}
  Q -- "COMPLETED, same request" --> OK200["200 + the original booking"]
  Q -- "different request" --> E422["422 idempotency-key-reused"]
  Q -- "no, or not finished" --> PL["plan technician + bay"]
  PL --> CL["BEGIN<br/>INSERT k ON CONFLICT DO NOTHING"]
  CL -- "k exists" --> ST{"k's row"}
  ST -- "different request" --> E422
  ST -- COMPLETED --> OK200
  ST -- "IN_FLIGHT (defensive)" --> E409["409 idempotent-request-in-flight"]
  CL -- "claimed" --> W["INSERT appointment + event + outbox<br/>k → COMPLETED + response body"]
  W --> C201["COMMIT → 201"]
  W -- "no pair fits" --> RB["ROLLBACK<br/>k is released too"]
```

Two clicks with the same key, at the same moment:

```mermaid
sequenceDiagram
  participant A as Click 1
  participant B as Click 2 (same key)
  participant DB as PostgreSQL
  A->>DB: BEGIN, INSERT key k
  B->>DB: BEGIN, INSERT key k
  Note over B,DB: blocks on k's uncommitted row
  A->>DB: INSERT appointment, k → COMPLETED, COMMIT
  DB-->>A: 201 Created
  DB-->>B: conflict, DO NOTHING
  B->>DB: read k: COMPLETED
  DB-->>B: 200, the same booking
```

| Rule | Why |
|---|---|
| Fingerprint = dealership, vehicle, service, time, preferred technician | Same key with a different body is a client bug: `422`, not a silent replay |
| Completed keys are read **before** planning | A retry of the booking that took the last pair would otherwise get `409` instead of its own booking |
| The claim shares the booking's transaction | A rolled-back booking leaves no key behind; simultaneous retries meet at the unique index |
| Not `@nestjs/idempotency` | Its store sits outside the booking transaction |

Full reasoning: [ADR 0004](docs/adr/0004-idempotent-booking.md).

## AI Collaboration Narrative

Phase by phase (user stories, design, scenarios, plan, build, tests, docs):
[`docs/ai-collaboration.md`](docs/ai-collaboration.md).

- **Strategy.** AI first as a design adversary: 36 scenarios and 18 ambiguities
  before any code. That is where the race was found, so the schema came first.
- **Verification.** No rule is accepted until a test fails when the rule is
  removed. Checked by breaking things on purpose: `<` to `<=` in `overlaps()`
  turns three tests red.
- **What it caught.**
  - A twenty-line probe overturned a confident argument about how Postgres
    handles an update, so a workaround was never written.
  - 152 green tests, yet the first real request got `400`: the code and its
    fixtures shared one wrong assumption (`z.uuid()`).
  - The race script found three bugs the test suite could not. My first fix for
    one made it worse, until I read the log.
- **Ownership.** The AI was quick at boilerplate. Every decision (range bounds,
  which statuses free a slot, wait or move on under contention) stayed mine.
