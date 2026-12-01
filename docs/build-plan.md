# Scenario A — The Unified Service Scheduler · Build Plan

> Execution plan for the Keyloop technical assessment.
> Companion to `keyloop-assessment-proposal.md`, which decides *what* and *why*.
> This document decides **what gets built, in what order, and what proves it works**.

**Locked decisions:** Scenario A · **backend** implementation · Node 22 / TypeScript ·
PostgreSQL 16 · fresh repository (`keyloop-service-scheduler`), not this scratch kit.

---

## 0. The one-line thesis

> A booking is not "write a row after checking". It is **a constraint the database refuses to let you violate**, from any code path, any replica, any future bug.

Everything below exists to build that, prove it, and tell the story of catching an AI getting it wrong.

---

## 1. Assumption register

The brief invites assumptions. These are the ones this build makes. Every one of them belongs in the System Design Document verbatim — documenting them is scored; silently picking one is not.

| # | Ambiguity | Assumption taken | Reversible? |
|---|---|---|---|
| ASM-1 | Who picks the technician / bay? | **System auto-assigns.** The request carries vehicle + service type + dealership + desired time only, exactly as the brief words it. `preferredTechnicianId` accepted as a soft hint that reorders candidates but never guarantees. | Cheap |
| ASM-2 | Is slot discovery in scope? | **Yes.** `GET /availability` is advisory and may be stale; `POST /appointments` is authoritative. The split is the central architectural idea. | Core |
| ASM-3 | Behaviour on conflict | **409 + nearest 3 viable alternatives** in the problem+json body. | Cheap |
| ASM-4 | Multiple services per appointment | **One service type per appointment.** Bundles (MOT + oil change) are v2: they change duration, skill union and possibly resource count. | Expensive |
| ASM-5 | Duration source | **Fixed property of the service type.** Per-model labour times exist in a real DMS; an override field is reserved on the request but unused. | Cheap |
| ASM-6 | Technician concurrency | **Exclusive.** One technician works one vehicle at a time, for the whole duration. | Core |
| ASM-7 | Bay occupancy | **Whole duration**, not just lift time. | Core |
| ASM-8 | Meaning of "qualified" | **Set containment**: `technician.skills ⊇ serviceType.required_skills`. Certification expiry is modelled as a future column, not enforced. | Cheap |
| ASM-9 | Opening hours & technician shifts | **In scope and modelled.** The brief never mentions them; without them the system is a toy that books a service at 3am on Christmas Day. | Core |
| ASM-10 | Multi-day services | **Not supported.** A booking must fit inside one opening window and one shift. Bodywork is explicitly excluded. | Expensive |
| ASM-11 | Turnaround buffer | **Configurable per dealership, default 0.** Stored as part of the blocking range (see §4.2). | Cheap |
| ASM-12 | Lead time / horizon | **≥ 2h lead, ≤ 90 days horizon**, both configuration. | Cheap |
| ASM-13 | Actor | **Service-advisor-facing API.** Auth stubbed as a header principal carrying a dealership scope; the OIDC seam exists but is not wired. | Cheap |
| ASM-14 | Tenancy | **Multi-dealership.** Every query is scoped by `dealership_id`; no cross-dealership booking exists in the domain, which is also the documented sharding key. | Core |
| ASM-15 | Cancellation | **Any time, free, slot released immediately.** No window, no fee. | Cheap |
| ASM-16 | Notifications | **Out of scope**, stubbed behind an `appointment.confirmed` outbox event. | Cheap |
| ASM-17 | Vehicle double-booking | **Allowed.** Planned as a third exclusion constraint on `vehicle_id`; later dropped (`0008`), because the brief constrains bookings by bay and technician only. | Core |
| ASM-18 | Parts, loaner cars, drop-off vs wait | **Out of scope**, named as the integration seam to the Supply domain. | Cheap |

Two further decisions worth stating because they are not obvious:

- **`NO_SHOW` does not free the slot.** Only `CANCELLED` does. The workshop time was consumed; the customer may still turn up. This is a deliberate asymmetry in the exclusion-constraint predicate.
- **Technician shifts are materialised** as concrete `tstzrange` rows over the booking horizon rather than evaluated as recurrence rules at query time. Recurrence + exceptions + DST is a correctness minefield; materialising makes availability a pure range query and makes the tests honest.

---

## 2. Target repository layout

```
keyloop-service-scheduler/
├── README.md                      # build / run / test + AI Collaboration Narrative
├── docker-compose.yml             # api + postgres, one command to a running system
├── Dockerfile                     # multi-stage, non-root
├── docs/
│   ├── system-design.md           # Part 1 deliverable
│   ├── ai-collaboration.md        # dated prompt → output → verdict log
│   ├── assumptions.md             # §1 of this document
│   ├── adr/
│   │   ├── 0001-hexagonal-lite-layering.md
│   │   ├── 0002-exclusion-constraints-over-locking.md
│   │   ├── 0003-advisory-reads-authoritative-writes.md
│   │   └── 0004-idempotency-keys-on-booking.md
│   └── api/openapi.yaml           # generated from Zod, never hand-edited
├── migrations/                    # plain SQL, forward-only
├── src/
│   ├── domain/                    # pure. no I/O, no framework, no clock
│   ├── application/               # use cases, transactions, idempotency
│   ├── adapters/                  # Kysely repositories, clock, outbox
│   ├── api/                       # Fastify routes, Zod schemas, problem+json
│   └── platform/                  # config, logging, metrics, tracing, shutdown
├── tests/
│   ├── unit/                      # domain, milliseconds, no Docker
│   ├── property/                  # fast-check over the interval algebra
│   ├── integration/               # Testcontainers Postgres
│   ├── concurrency/               # the headline proof
│   └── contract/                  # route behaviour + error shapes
├── harness/index.html             # one-file client stub for the demo
├── scripts/race.ts                # committed, re-runnable concurrency proof
├── requests.http                  # cURL / REST Client examples
└── .github/workflows/ci.yml
```

---

## 3. Milestones

Five milestones, ~17–22 focused hours, mapped onto three days. **Ordering is deliberate: the invariant is built on day one, not bolted on at the end.** If the schedule slips, the cut lines in §7 fire from the bottom.

### M0 · Rails — 2h

Fresh repo; TypeScript strict; ESLint + Prettier; Vitest; `docker-compose.yml` with Postgres 16 and the API; multi-stage Dockerfile running as non-root; GitHub Actions running lint → typecheck → test; `/healthz` (process alive) and `/readyz` (DB reachable, migrations applied) with a smoke test.

**Done when:** `docker compose up` followed by `curl localhost:3000/healthz` returns 200, and CI is green on an almost-empty suite. CI exists from hour one so every claim the README makes is verifiable by the reviewer rather than asserted.

### M1 · Schema and the invariant — 3h · *critical path*

Migrations for the full model (§4). `btree_gist`. Three partial `EXCLUDE` constraints. A realistic seed: one dealership, 4 bays with differing capabilities, 5 technicians with differing skills and shifts, 6 service types, a handful of customers and vehicles.

Then — **before a single line of application code** — an integration test that opens two transactions, inserts two overlapping appointments for the same technician, and asserts Postgres rejects the second with `23P01`. Plus its mirror: two *adjacent* `[)` bookings must both succeed.

**Done when:** the database refuses to hold an invalid state, proven by a test, with no application code in the picture. Everything after this is an optimiser on top of a foundation that cannot be wrong.

### M2 · Domain layer, pure — 4h

Value objects and pure functions, zero I/O, injected `Clock`:

`TimeSlot` (half-open `[start, end)`) · `overlaps` / `abuts` / `contains` · `blockingRange(serviceSlot, bufferMinutes)` · `fitsWithinOpeningHours` (multi-window days) · `fitsWithinShift` · `isQualified` / `isCapable` (set containment) · `canTransition(from, to)` status machine · lead-time and horizon rules.

Timezone maths via Luxon: all instants stored UTC, opening hours expressed as local wall-clock times resolved against the dealership's IANA zone. Durations are added in absolute time, so a two-hour job over a DST boundary occupies two real hours, not two wall-clock hours.

Unit tests plus **property-based tests** (fast-check): generate thousands of random bookings, assert the overlap algebra is internally consistent and that no two accepted bookings for one resource ever overlap.

**Done when:** A4, B3, B6, C1–C3, C5–C8, D5 and E5 all pass in under a second without Docker.

### M3 · Write path — 5h

`BookAppointment` use case:

```
validate schema
  → resolve idempotency key (replay? return stored response)
  → load dealership, service type, vehicle, customer  [tenant-scoped]
  → computeSlot(desiredStart, serviceType.duration) → blockingRange(buffer)
  → reject early: past / lead time / horizon / opening hours / closed day
  → candidate technicians (skills ⊇ required ∧ shift covers ∧ no blackout ∧ no appointment)
  → candidate bays       (capabilities ⊇ required ∧ no blackout ∧ no appointment)
  → order candidate pairs by assignment strategy
  → BEGIN
      for each pair:
        SAVEPOINT p; INSERT appointment;
        on 23P01 → ROLLBACK TO p; next pair
        on success → INSERT outbox; INSERT appointment_event; store idempotent response; COMMIT
      exhausted → ROLLBACK; 409 slot-unavailable
```

Errors as **RFC 9457 problem+json** with stable machine-readable types: `slot-unavailable`,
`no-qualified-technician`, `no-bay-available`, `service-not-offered`, `outside-opening-hours`,
`lead-time-violation`.

**The `SAVEPOINT` is not optional.** In Postgres a constraint violation poisons the whole transaction — retrying the next candidate without a savepoint yields `25P02 current transaction is aborted`. This is precisely the kind of detail a code-generating model gets confidently wrong, and it is worth a dated entry in the AI log when it happens.

**Done when:** B1, B2, B4, B7, E1–E4, G1–G3 pass — B4 being N concurrent identical bookings for the last feasible pair producing exactly one `201`, N−1 `409`, and exactly one row.

### M4 · Read path and lifecycle — 4h

`GET /availability` — generate candidate starts at a configurable granularity across the requested window, fetch **all** busy ranges for the window in one query per resource type (no N+1), subtract in memory, intersect with opening hours and shifts, return slots annotated with the count of free resources. Bounded by a maximum window so a caller cannot ask for a year.

`PATCH /appointments/{id}` reschedule — atomic, and must not collide with its own old slot.
`POST /appointments/{id}/cancellation` — status to `CANCELLED`, slot immediately rebookable.
`GET /appointments/{id}` and a filtered list.
409 responses enriched with the nearest viable alternatives.

**Done when:** A1–A3, D1–D3, F2, F3 pass, and B5 is covered by a test documenting the known limitation rather than hiding it.

### M5 · Observability, contract, demo, narrative — 5h

- **Logging** — Pino JSON to stdout, every line carrying `correlationId`, `dealershipId`, `appointmentId` where known; redaction list for customer name and contact. No `console.log` anywhere.
- **Metrics** — RED on HTTP, plus the domain metrics an SRE would actually alert on: `booking_conflicts_total{reason}` (a spike means availability data is stale or one resource is hot), `availability_search_duration_seconds`, `appointments_created_total{service_type}`, `bay_utilisation_ratio{dealership}`.
- **Tracing** — OpenTelemetry auto-instrumentation for HTTP and `pg`, manual spans for `availability.search`, `booking.resolve_candidates`, `booking.insert`; trace id echoed in a response header so a failing cURL ties straight to a trace. *(First cut line — see §7.)*
- **Contract** — OpenAPI 3.1 generated from the same Zod schemas that validate requests, so spec and behaviour cannot drift. Served at `/docs`, committed to `docs/api/openapi.yaml`, plus `requests.http`.
- **Demo** — `harness/index.html`: one file, fetch + a table, enough to show availability → book → conflict live. `scripts/race.ts`: the committed concurrency proof the reviewer can re-run themselves.
- **Narrative** — README, system design document, ADRs, `docs/ai-collaboration.md`.
- Record the video **last**, once the demo path is stable.

---

## 4. Technical core

### 4.1 Domain model

```
Dealership ──┬── OpeningHours        (per weekday + dated exceptions)
             ├── ServiceBay          (capabilities[])
             ├── Technician          (skills[]) ── TechnicianShift (materialised ranges)
             ├── ServiceType         (duration, required_skills[], required_capabilities[])
             └── Appointment         (the booking record)

ResourceBlackout  (TECHNICIAN | BAY, range, reason)   -- maintenance, sickness, holiday
Customer ── Vehicle
```

`ResourceBlackout` is the quiet win: bay maintenance and technician absence become **the same interval type** as an appointment, so one constraint engine handles both and there is no special case anywhere in the code.

### 4.2 Schema — the parts that matter

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE appointment_status AS ENUM
  ('CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW');

CREATE TABLE appointment (
  id               uuid PRIMARY KEY,
  dealership_id    uuid NOT NULL REFERENCES dealership(id),
  customer_id      uuid NOT NULL REFERENCES customer(id),
  vehicle_id       uuid NOT NULL REFERENCES vehicle(id),
  service_type_id  uuid NOT NULL REFERENCES service_type(id),
  technician_id    uuid NOT NULL REFERENCES technician(id),
  service_bay_id   uuid NOT NULL REFERENCES service_bay(id),

  -- what the customer is told
  service_starts_at timestamptz NOT NULL,
  service_ends_at   timestamptz NOT NULL,
  -- what the resources are actually blocked for: service + turnaround buffer
  slot             tstzrange NOT NULL,

  status           appointment_status NOT NULL DEFAULT 'CONFIRMED',
  created_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT slot_non_empty   CHECK (NOT isempty(slot)),
  CONSTRAINT slot_half_open   CHECK (lower_inc(slot) AND NOT upper_inc(slot)),
  CONSTRAINT service_ordered  CHECK (service_ends_at > service_starts_at)
);

ALTER TABLE appointment ADD CONSTRAINT appt_technician_no_overlap
  EXCLUDE USING gist (technician_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');

ALTER TABLE appointment ADD CONSTRAINT appt_bay_no_overlap
  EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');

ALTER TABLE appointment ADD CONSTRAINT appt_vehicle_no_overlap
  EXCLUDE USING gist (vehicle_id WITH =, slot WITH &&)
  WHERE (status <> 'CANCELLED');
```

(The vehicle constraint was built, then dropped in `0008`: see ASM-17.)

Three design points hiding in that DDL, each worth a sentence in the design doc:

1. **Two ranges, one stored.** `slot` is the *blocking* range (service plus buffer); `service_starts_at/ends_at` is what the customer sees. The constraint operates on the blocking range, so turnaround time is enforced by the same mechanism as overlap — no second code path.
2. **`[)` half-open bounds.** A 09:00–10:00 and a 10:00–11:00 booking for one technician do not overlap. Get the bound inclusivity wrong and every back-to-back booking in the dealership is rejected. This is the single most likely silent bug in the whole system.
3. **The predicate names only `CANCELLED`.** `NO_SHOW` and `COMPLETED` still hold their slot. Deliberate (ASM, §1).

### 4.3 Why exclusion constraints, stated as a trade-off

| Approach | Verdict |
|---|---|
| `SELECT` then `INSERT` | Broken. Textbook TOCTOU — and the default output of a code-generating model. |
| `SELECT … FOR UPDATE` on resource rows | Correct, but the invariant lives in a lock every future code path must remember to take. One forgetful migration or background job and it is gone. |
| `SERIALIZABLE` isolation | Correct, but pushes retry handling into every caller and costs throughput on an unrelated workload. |
| **GiST `EXCLUDE`** | The invariant is a property of the schema. Unviolatable from any code path, any replica, any ORM. Conflicts surface as `23P01`, mapped to `409`. |

The honest limitation to state out loud: all bookings for one technician serialise on one GiST index entry. For a dealership — tens of bays, hundreds of bookings a day — that is correct and fast, and the documented path beyond it is partitioning by `dealership_id`, since no cross-dealership booking exists in the domain.

### 4.4 Candidate resolution

```sql
SELECT t.id
FROM technician t
WHERE t.dealership_id = $dealership
  AND t.skills @> $required_skills
  AND EXISTS (SELECT 1 FROM technician_shift s
              WHERE s.technician_id = t.id AND s.slot @> $slot)
  AND NOT EXISTS (SELECT 1 FROM resource_blackout b
                  WHERE b.resource_type = 'TECHNICIAN'
                    AND b.resource_id = t.id AND b.slot && $slot)
  AND NOT EXISTS (SELECT 1 FROM appointment a
                  WHERE a.technician_id = t.id
                    AND a.status <> 'CANCELLED' AND a.slot && $slot)
ORDER BY <assignment strategy>;
```

GIN indexes on `skills` and `capabilities`; the GiST indexes come free with the exclusion constraints.

**The assignment strategy is a real decision, not a detail.** The brief hands you a bipartite matching problem: with several qualified technicians and several capable bays, *which pair* you choose changes whether tomorrow's bookings still fit. First-fit fragments the day; least-loaded levels utilisation; best-fit preserves contiguous blocks for long jobs. This build implements **least-loaded-first** behind a `AssignmentStrategy` interface and documents the alternatives. Even shipping one strategy, naming the interface proves the problem was seen — most submissions will not notice there is a choice.

### 4.5 API surface

```
GET   /api/v1/dealerships/{id}/availability?serviceTypeCode&from&to[&granularityMinutes]
POST  /api/v1/appointments                      # Idempotency-Key required
GET   /api/v1/appointments/{id}
GET   /api/v1/appointments?dealershipId&date&status
PATCH /api/v1/appointments/{id}                 # reschedule
POST  /api/v1/appointments/{id}/cancellation
GET   /healthz   /readyz   /metrics   /docs
```

Idempotency is implemented as `INSERT … ON CONFLICT DO NOTHING` on the key table: inserting row means first arrival; no row means replay, so return the stored response, or `409` if the original is still in flight.

---

## 5. Test matrix

36 scenarios, each mapped to the cheapest layer that can actually prove it. ★ marks the ones that appear in the video.

> This table is the *plan*. What each scenario actually ended up being proved by, down to the test and the line, is [`scenarios.md`](scenarios.md).

| ID | Scenario | Layer |
|---|---|---|
| A1 | Standard booking, ample capacity → tech + bay assigned | integration |
| A2 ★ | Browse availability, book an offered slot | integration |
| A3 | Specialist job: EV-HV tech **and** EV-charger bay | integration |
| A4 ★ | Back-to-back 09:00–10:00 then 10:00–11:00 must **succeed** | unit + integration |
| B1 | Technician free, no bay → `no-bay-available` | integration |
| B2 | Bay free, no *qualified* technician → `no-qualified-technician` | integration |
| B3 | Tail overlap: start free, duration doesn't fit | unit + integration |
| B4 ★ | N concurrent requests, last slot → one 201, N−1 409, one row | concurrency |
| B5 | Greedy assignment falsely rejects a feasible pair | integration *(documents a known limitation)* |
| B6 | 15-min buffer rejects a literally-adjacent booking | unit + integration |
| B7 | No bay in the building has the capability → permanent reject | integration |
| C1 | Outside opening hours | unit |
| C2 | Starts open, ends after closing | unit |
| C3 | Public holiday / closed day | unit + integration |
| C4 | Shift ends mid-service, or job straddles a break | integration |
| C5 ★ | DST transition: 2h job from 01:30 on clocks-change morning | unit + property |
| C6 | Request in the past | unit |
| C7 | Minimum lead time and maximum horizon | unit |
| C8 | Multi-day service rejected (ASM-10) | unit |
| D1 ★ | Cancel → slot immediately rebookable | integration |
| D2 | Reschedule is atomic and ignores its own old slot | integration |
| D3 | No-show does **not** free the slot | integration |
| D4 | Overrun cascade — *out of scope, documented* | — |
| D5 | Illegal status transitions rejected | unit |
| E1 | Unknown vehicle / vehicle not owned by customer | integration |
| E2 | Service type not offered by this dealership | integration |
| E3 | Same vehicle at an overlapping time → booked (ASM-17) | integration |
| E4 ★ | Duplicate submit replays, creates no second booking | integration + concurrency |
| E5 | Malformed input: negative duration, end before start | contract |
| F1 | Technician sickness → blackout covers it; bulk reassignment *out of scope* | covered by F2's shared blackout path |
| F2 | Bay maintenance blackout behaves exactly like a booking | integration |
| F3 | Dealer A cannot read or book dealer B | contract |
| F4 | Availability across a week × 12 bays × 20 techs stays cheap | *cut (§7); replaced by a fixed-query-count test* |
| G1 | DB failure mid-booking leaves no row and emits no event | integration |
| G4 | Two bookings reaching for each other's resources deadlock; the loser retries | integration |
| G2 | Conflict on candidate #1 doesn't poison the transaction (`SAVEPOINT`) | integration |
| G3 | Stale availability offering a gone slot fails cleanly as 409 | integration |
| — | Property: no two accepted bookings for one resource ever overlap | property |

**The gate:** no AI-written business rule is accepted until a test exists that fails when that rule is removed. Spot-check it by deliberately breaking the constraint and confirming the suite goes red — a test that passes both with and without the rule is proving nothing.

---

## 6. AI collaboration — run it as an experiment, not a postscript

This is a primary evaluation criterion and the cheapest place to stand out, because most submissions will write three vague sentences afterwards. The log must be captured **while building**.

`docs/ai-collaboration.md`, one dated entry per non-trivial interaction:

```
## 2026-11-27 · Booking write path
**Prompt (abridged):** …
**Produced:** SELECT availability, then INSERT. No lock, no constraint.
**Verdict:** REJECTED — textbook TOCTOU.
**How I verified:** wrote tests/concurrency/last-slot.test.ts first; 20 parallel
requests produced 20 × 201 and 20 rows. Test went green only after the exclusion
constraint landed.
```

**Working method:**

1. **AI as design adversary before code generator.** Have it attack the data model and enumerate failure modes first; keep the transcript.
2. **Spec-first prompting.** Feed the domain invariants and acceptance criteria as written constraints, then have it implement against them. Direction, not vibes.
3. **Red-team its own output.** Ask it to find the concurrency bug in the code it just wrote — then verify independently with a test rather than believing the answer.
4. **Tests are the gate** (§5).
5. **Commit hygiene.** `ai:` for drafted, `fix:` for hand-corrected, so the git history is itself the audit trail.

**Anchor stories to capture** — these are predictable, which is exactly why to watch for them: the TOCTOU race; the missing `SAVEPOINT` on retry; `[]` vs `[)` bound inclusivity; DST duration arithmetic; and — for honesty — at least one place the AI was genuinely better than working alone (migration boilerplate, Zod↔OpenAPI plumbing, fixtures, docs scaffolding).

Candour reads as ownership. Uniform praise reads as a sales pitch.

---

## 7. Cut lines, in firing order

The failure mode of this plan is an ambitious half-finished repo. If time runs short, cut from the bottom of the value-per-hour list — **never** from the top.

| Order | Cut | Replace with |
|---|---|---|
| 1 | OpenTelemetry tracing | One ADR + a paragraph in the design doc describing the seam |
| 2 | Outbox **relay** | Keep the outbox table and the transactional write; document the relay as unbuilt |
| 3 | 409 alternatives (ASM-3) | Plain 409 with a precise reason code |
| 4 | Reschedule endpoint | Cancel + rebook, documented as the deliberate v1 shape |
| 5 | Benchmark F4 | A paragraph on query shape and index choice |

**Never cut:** the exclusion constraints, the concurrency test, the domain layer's purity, idempotency, the seed data, the README, or the AI log. Those six are the submission.

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| Testcontainers slow or unavailable in CI | Fall back to a GitHub Actions `services: postgres` container; keep the connection string the only difference |
| Timezone/DST correctness burns a day | Luxon, UTC storage, local wall-clock opening hours; property test C5 written early as the canary |
| Scope creep into shift recurrence rules | Shifts are materialised ranges (ASM note, §1). Recurrence is explicitly v2 |
| Demo fragile on video day | Seed data committed; `scripts/race.ts` re-runnable; record last; rehearse the happy path once |
| Observability stack eats the final day | It is cut line #1. A described seam scores nearly as well as a wired one |
| Over-polishing the design doc | Timebox it. Diagrams in Mermaid in-repo, not a drawing tool |

---

## 9. Video plan — 8 minutes

| Time | Beat |
|---|---|
| 0:00–0:45 | Who I am; Scenario A; why A — it is the only one where correctness is genuinely hard |
| 0:45–3:00 | The design: check-then-act, and why the invariant belongs in the schema rather than the application |
| 3:00–4:15 | Implementation: layering, candidate resolution, `SAVEPOINT` retry, idempotency, error contract |
| 4:15–6:00 | **Demo:** availability → book → double-book rejected → cancel frees the slot → 20 concurrent bookings, exactly one wins |
| 6:00–7:15 | AI collaboration: the race-condition catch, shown from the log, with the test that caught it |
| 7:15–8:00 | Trade-offs, assumptions, what I would build next, what I learned |

The concurrency demo is the centrepiece. It is the only thing in this assessment that is visually dramatic *and* technically substantial, and it compensates entirely for having no frontend.

---

## 10. Definition of done

- [ ] `git clone && docker compose up` gives a reviewer a working, seeded system in one command
- [ ] `npm test` runs unit, property, integration, concurrency and contract suites; CI green
- [ ] The concurrency proof is re-runnable by the reviewer via `scripts/race.ts`
- [ ] Every one of the 36 scenarios is either a passing test or an explicitly documented exclusion
- [ ] `docs/system-design.md` contains the architecture diagram, component roles, data flow, technology justifications, observability strategy, and the GenAI design-phase section the brief asks for
- [ ] `docs/assumptions.md` lists all 18 assumptions
- [ ] `docs/ai-collaboration.md` holds dated entries written during the build, not after it
- [ ] README explains build, run, test, and the AI Collaboration Narrative
- [ ] Video recorded, 5–10 minutes, covering all five required beats
