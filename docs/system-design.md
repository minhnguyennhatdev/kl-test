# System design — Unified Service Scheduler

Scenario A of the Keyloop technical assessment, backend implementation.
Companion to [`README.md`](../README.md) (how to run it) and the
[ADRs](adr/) (why each decision went the way it did).

---

## 1. The problem, honestly stated

A dealership service department sells one thing: **technician hours in a bay**.
Both are scarce, both are needed for the whole of a job, and the brief's second
requirement — *"check for the availability of both a ServiceBay and a qualified
Technician for the entire service duration"* — is a check-then-act race the moment
two service advisors are on the phone at once.

Everything else in the scenario is ordinary CRUD. This one sentence is not, and
the system is built around it.

```
Advisor A                          Advisor B
  │ is 09:00 free? ──► yes            │
  │                                   │ is 09:00 free? ──► yes
  │ book 09:00     ──► ok             │
  │                                   │ book 09:00     ──► ok
  ▼                                   ▼
        one technician, two cars, nine o'clock
```

A `SELECT` then an `INSERT` cannot close that window, however carefully the
application is written — and it is the default shape a code generator produces,
which is part of why it was worth building around.

## 2. What the brief leaves open

The brief is deliberately ambiguous and asks for assumptions to be documented.
These are the eighteen this build makes, each with what it would cost to reverse.
`Core` means the schema or the central design decision depends on it; `expensive`
means a rework; `cheap` means a configuration change or a new column.

| # | Ambiguity | Assumption taken | Reverse |
|---|---|---|---|
| ASM-1 | Who picks the technician and bay? | **The system assigns them.** The request carries vehicle, service type, dealership and desired time only — exactly as the brief words it. `preferredTechnicianId` is a soft hint that reorders candidates and never makes an unqualified or busy one eligible. | cheap |
| ASM-2 | Is slot discovery in scope? | **Yes.** `GET /availability` is advisory and may be stale; `POST /appointments` is authoritative. The split is the central architectural idea (§6, [ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). | core |
| ASM-3 | Behaviour on conflict | **409 carrying the three nearest viable alternatives**, so an advisor can offer them while the customer is still on the phone. | cheap |
| ASM-4 | Several services per appointment | **One service type per appointment.** A bundle changes duration, the union of required skills and possibly the resource count. | expensive |
| ASM-5 | Where duration comes from | **A fixed property of the service type.** Per-model labour times exist in a real DMS; the override field is reserved on the request and unused. | cheap |
| ASM-6 | Technician concurrency | **Exclusive.** One technician, one vehicle, for the whole duration. | core |
| ASM-7 | Bay occupancy | **The whole duration**, not just lift time. | core |
| ASM-8 | What "qualified" means | **Set containment**: `technician.skills ⊇ serviceType.required_skills`. Certification expiry is a future column, not enforced. | cheap |
| ASM-9 | Opening hours and shifts | **In scope and modelled.** The brief never mentions them; without them the system books a service at 3am on Christmas Day. | core |
| ASM-10 | Multi-day services | **Not supported.** A booking fits inside one opening window and one shift. Bodywork is explicitly excluded. | expensive |
| ASM-11 | Turnaround buffer | **Per dealership, default 0.** Carried in the blocking range, not a second code path (§4). | cheap |
| ASM-12 | Lead time and horizon | **At least 2h ahead, at most 90 days out.** Both configuration. | cheap |
| ASM-13 | Who the caller is | **A service-advisor-facing API.** Auth is stubbed as a header principal carrying a dealership scope; the OIDC seam exists and is not wired. | cheap |
| ASM-14 | Tenancy | **Multi-dealership.** Every query is scoped by `dealership_id`, which is also the documented sharding key (§10). | core |
| ASM-15 | Cancellation | **Any time, free, slot released immediately.** No window, no fee. | cheap |
| ASM-16 | Notifications | **Out of scope**, stubbed behind an `appointment.confirmed` outbox row. | cheap |
| ASM-17 | Vehicle double-booking | **Prevented.** A vehicle cannot be on two ramps at once, at this dealership or any other. Not in the brief; obviously true in the domain. | core |
| ASM-18 | Parts, loan cars, drop-off vs wait | **Out of scope**, named as the integration seam to the Supply domain. | cheap |

Two more that are not obvious enough to leave unsaid:

- **`NO_SHOW` does not free the slot. Only `CANCELLED` does.** The workshop's time
  was consumed and the customer may still turn up. That asymmetry is a single
  predicate on the exclusion constraints, and it is deliberate.
- **Technician shifts are materialised** as concrete ranges over the booking
  horizon rather than evaluated as recurrence rules at query time. Recurrence plus
  exceptions plus daylight saving, evaluated per query, is a correctness minefield;
  concrete ranges make availability an ordinary range query and make the tests
  honest.

---

## 3. The decision everything else follows from

The invariant lives in the schema, as PostgreSQL `EXCLUDE` constraints over
`tstzrange`:

```sql
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (vehicle_id     WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

A double-booked technician, bay or vehicle is **unrepresentable** — from this
service, from a future admin tool, from a migration, from a replica, from a
developer in `psql` at 2am. Correctness stops being something every code path has
to remember.

Alternatives, and why not ([ADR 0002](adr/0002-exclusion-constraints.md)):

| Approach | Verdict |
|---|---|
| `SELECT` then `INSERT` | Broken. The race above. |
| `SELECT … FOR UPDATE` on resource rows | Correct, but the invariant lives in a lock every future code path must remember to take. |
| `SERIALIZABLE` | Correct, but pushes retry handling into every caller and taxes unrelated work. |
| **GiST `EXCLUDE`** | The invariant is a property of the data. Chosen. |

Two consequences run through the whole codebase:

- **Ranges are half-open `[start, end)`.** 09:00–10:00 and 10:00–11:00 are
  adjacent, not overlapping. With `[]` every back-to-back booking in the workshop
  is rejected — the kind of bug that looks like "the system is being difficult".
- **The resource is held for the *blocking* range**, service plus the dealership's
  turnaround buffer, while the customer is told the *service* range. One column
  pair for each, with a `CHECK` that the blocking range covers the service range.

## 4. The data model

Everything hangs off a dealership, because nothing in this domain crosses one.

```
dealership ──┬── opening_hours       weekly windows, ISO weekday, local wall clock
             ├── opening_exception   dated override: bank holiday, or one-off hours
             ├── service_bay         capabilities[]  LIFT · ALIGNMENT_RIG · EV_CHARGER
             ├── technician          skills[]        EV_HV · DIAGNOSTICS · MOT
             │      └── technician_shift     materialised tstzrange, non-overlapping
             ├── service_type        code · duration_minutes
             │                       required_skills[] · required_capabilities[]
             ├── customer ── vehicle          VIN, globally unique
             └── appointment         ◄── the booking record

resource_blackout    technician XOR bay, over a tstzrange    sickness, maintenance
appointment_event    append-only audit trail
idempotency_key      claimed inside the booking transaction
outbox               written inside the booking transaction
```

`appointment` is where the scenario's "Confirmed Appointment Record" lives: it
associates a customer, a vehicle, a service type, **one technician and one bay**
over a half-open interval, with a status.

Four things about it are deliberate and none of them is obvious.

**Two ranges, one stored as a range.** `service_starts_at` / `service_ends_at` is
what the customer is told. `slot tstzrange` is what the resources are blocked
for — the service *plus* the dealership's turnaround buffer. The exclusion
constraints operate on `slot`, so a 15-minute turnaround is enforced by the same
mechanism as overlap itself rather than by a second code path that someone can
forget. A `CHECK` requires `slot` to contain the service range, so the two cannot
drift apart.

**Bounds are constrained, not merely conventional.** `CHECK (lower_inc(slot) AND
NOT upper_inc(slot))` means the database rejects a row that is not half-open.
Inclusivity is the single most dangerous detail in interval code — make the upper
bound inclusive and every back-to-back booking in the workshop is refused — so it
is enforced rather than remembered.

**Skills and capabilities are arrays with GIN indexes**, and qualification is set
containment (`@>`). A join table would be more normal and would buy nothing here:
these sets are tiny, read on every availability query, and never queried from the
other direction. They are `text[]` rather than an enum on purpose: a status is a
closed set this system owns, whereas skills are a business vocabulary that grows,
and a new certification should not need a migration. The price is that a
misspelled skill is stored happily and silently matches nothing.

**A blackout names exactly one resource**, guarded by
`CHECK (num_nonnulls(technician_id, service_bay_id) = 1)`, rather than carrying a
polymorphic `resource_type` + `resource_id` pair. Real foreign keys survive, and
because a blackout is the same interval type as an appointment, availability
subtracts both with one code path.

One detail reaches outside the dealership: **VIN is globally unique.** One
physical vehicle exists once, whichever dealership services it, which is what
makes the vehicle overlap constraint meaningful across tenants (ASM-17).

---

## 5. Shape

```
                    ┌───────────────────────────────────────────┐
   advisor ────────►│  SchedulingController   AvailabilityCtrl  │  HTTP, Zod-validated
                    ├───────────────────────────────────────────┤
                    │  BookingService         AvailabilitySvc   │  use cases, policy
                    ├───────────────────────────────────────────┤
                    │  domain/  time-slot · opening-hours ·     │  pure, no I/O,
                    │           booking-policy · qualification  │  no clock, no Nest
                    ├───────────────────────────────────────────┤
                    │  AppointmentRepository  AvailabilityRepo  │  SQL, transactions
                    └────────────────────┬──────────────────────┘
                                         ▼
                    ┌───────────────────────────────────────────┐
                    │  PostgreSQL 16 — btree_gist, tstzrange    │
                    │  the invariant lives here                 │
                    └───────────────────────────────────────────┘
```

`domain/` is pure on purpose: 160 unit tests run in about 300ms with no Docker,
which is only possible while nothing in there reads a clock or a database. The
clock itself is injected (`IClock`), so lead time, booking horizon and
daylight-saving behaviour are deterministic under test rather than "re-run it in
March".

## 6. The two halves of the API

```
GET    /api/v1/reference                       one read; scoped by the header

GET    /api/v1/dealerships/{id}/availability   advisory; may be stale; paged
       ↳ full slots are listed at capacity 0, not dropped
POST   /api/v1/appointments                    Idempotency-Key required
GET    /api/v1/appointments                    window, status, technician, VIN; paged
GET    /api/v1/appointments/{id}
PATCH  /api/v1/appointments/{id}               reschedule
POST   /api/v1/appointments/{id}/cancellation  retry-safe

GET    /healthz  /readyz  /metrics  /openapi.json  /harness   outside the prefix
```

Both lists take `limit` and `offset` and answer with a `page` object carrying
`limit`, `offset` and `total`. The total describes the filter rather than the
page, so a client can tell a short day from a short page — and it is still
reported when the offset lands past the end.

Failures are RFC 9457 problem+json with a stable machine-readable `type`, because
a booking client has to tell them apart without reading English. The full list of
slugs is in the README; the split that matters is in §8. The document at
`/openapi.json` is generated from the same Zod schemas that validate requests, so
it cannot describe an API this service does not serve
([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)).

The first is **reference** rather than advisory: nothing in it goes stale between
read and write, and nothing is decided by it. It exists because the alternative is
a client that hard-codes dealership ids, service codes and VINs — which is how a
client and the database quietly stop agreeing.

It is one read rather than three, and it takes its scope from the principal header
alone. There is no path parameter to disagree with the header, so the route cannot
serve a 403 at all: send no scope and you get the list of dealerships you could
claim, which is how a client bootstraps (ASM-13). `search` narrows vehicles only —
the other lists are small and closed, while vehicles are the one collection a real
dealership cannot put in a dropdown.

**Reads are advisory. Writes are authoritative.**
([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md))

`GET /availability` is explicitly allowed to be stale. Two advisors reading the
same slot are both told it is free, and one of them loses at the write. Pretending
otherwise would mean locking on read, which turns a browsing screen into a
contention point.

It returns the **whole grid**, full slots included at `capacity: 0`. Dropping them
collapses two different answers into one: an advisor who cannot see 10:00 cannot
tell a booked bay from a closed workshop, and the customer on the phone is asking
exactly that. The empty grid is reserved for the case where it really is the only
honest answer — the dealership has nobody qualified or no capable bay for that
job at all, which the write path reports as a 422 rather than a 409.

It answers in a **fixed number of queries whatever the window**: five, regardless
of whether you ask for an hour or a fortnight. Every shift, booking and blackout
touching the window is fetched once and subtracted in memory. The naive shape —
ask the database once per candidate start — is several hundred round trips for a
fortnight at half-hour granularity, and a test asserts the counts are equal for an
hour and for a week.

Candidate starts are anchored to the **dealership's opening time**, not the
caller's clock, so a 30-minute granularity offers 08:00, 08:30, 09:00: the times a
service advisor says out loud.

## 7. Booking, step by step

```
POST /appointments
  │
  ├─ scope check ─────────────── 403 if booking into another dealership
  ├─ finished key? ───────────── 200 the original booking · 422 that key, another request
  ├─ load context ───────────── 404 unknown dealership / vehicle, 422 service not offered
  ├─ policy ──────────────────── 422 past, lead time, horizon, multi-day
  ├─ opening hours ───────────── 422 closed, or the job overruns closing
  ├─ candidate resolution ────── 422 nobody qualified ever · 409 nobody free then
  │
  └─ one transaction ───────────────────────────────────────────────┐
       SET LOCAL lock_timeout                                       │
       claim Idempotency-Key  (INSERT … ON CONFLICT DO NOTHING)     │
       for each candidate pair, in its own SAVEPOINT:               │
            INSERT appointment ──► 23P01? next pair                 │
                                └─► 55P03? next pair                │
       audit event + outbox message                                 │
       store the response against the key                           │
     ◄───────────────────────────────────────────────────────────── ┘
```

Five details that are not obvious, each of which cost something to learn:

- **`SAVEPOINT` per attempt.** In Postgres a constraint violation aborts the whole
  transaction; without a savepoint the second candidate dies with `25P02` and the
  booking fails while capacity sits free.
- **The idempotency key is claimed inside the booking transaction**
  ([ADR 0004](adr/0004-idempotent-booking.md)). That is the whole mechanism: a
  rolled-back booking releases its key, and a concurrent duplicate blocks on the
  unique index rather than racing. `@nestjs/idempotency` keeps keys in its own
  store and therefore cannot do this.
- **A finished key is read before any of that**, because the claim sits behind
  candidate resolution and a retry of the booking that took the last pair would
  otherwise be refused by the planner — which cannot tell a retry from a rival.
  The earlier read cannot see an uncommitted claim, so it takes nothing away from
  the paragraph above. Found by [capturing the evidence](scenarios.md#4--what-capturing-this-found),
  not by a test.
- **Running out of pairs must roll back**, not return. Returning commits the
  transaction — and with it the claimed key — so the caller's own legitimate retry
  would be refused for ever as "already in flight".
- **Don't queue for a contended pair.** An insert blocking on another booking's
  uncommitted row is waiting for one technician while four others may be free. A
  short `lock_timeout` turns that wait into `55P03`, which the loop reads as "try
  the next pair". Lowering it from 1500ms to 500ms took a 12-way race from 8–10
  seconds to under two, with *more* bookings succeeding.

## 8. The four ways a write loses, and what each becomes

The database is the authority, so the interesting work is translating what it says
into something a client can act on.

| What happened | SQLSTATE | Becomes | Why |
|---|---|---|---|
| Someone committed that pair first | `23P01` | try the next pair | Another technician may be free. |
| That pair is contended right now | `55P03` | try the next pair | Waiting is worse than moving on. |
| Postgres chose us as deadlock victim | `40P01` | retry the whole transaction | Our work was discarded; nothing to repair. |
| The statement budget went on waiting | `57014` | `409 slot-unavailable` | A lost race, not a fault. |
| Every pair gone, after re-reading | — | `409 slot-unavailable` | Honest. |
| This car is already on a ramp | `23P01` on the vehicle constraint | `409 vehicle-already-booked` | No pair can fix it; answer at once. |

A refusal that is merely "no" makes the caller guess, so a `409` carries the three
nearest bookable starts. A vehicle clash deliberately carries none: availability
knows about technicians and bays, not about where that car already is, so any
suggestion could fail for the same reason.

The **422/409 split** is the one a client most needs: 422 means *never* — nobody
here holds that skill, the dealership is shut — and 409 means *not then*. A client
that cannot tell them apart either gives up too early or retries for ever.

## 9. Running it

- **Logs.** Pino JSON to stdout. Every line emitted while handling a request
  carries its `correlationId` and `dealershipId`, via `AsyncLocalStorage` rather
  than by threading a logger through every signature. Customer name, email and
  phone are redacted at the root logger, once, instead of at each call site.
- **The correlation id is echoed** in `x-correlation-id` and repeated in every
  problem+json body, so a reviewer with a failing cURL goes straight to the lines
  for that request.
- **Metrics.** RED on every route, labelled with the route *pattern* — putting an
  appointment id in a Prometheus label is how you take out your own monitoring —
  plus the numbers an on-call engineer would actually page on:

  | Metric | What a change in it means |
  |---|---|
  | `booking_conflicts_total{reason}` | by reason: `slot-unavailable` rising means availability is going stale; `no-bay-available` means one resource is hot. Different pages. |
  | `appointments_created_total{service_type}` | the business number. |
  | `availability_search_duration_seconds` | the read path, which is the one customers feel. |
  | `bay_utilisation_ratio{dealership}` | sold bay-minutes over sellable bay-minutes, per dealership, in *its* time zone. |

- **Health.** `/healthz` has no dependencies — restarting the container cannot fix
  PostgreSQL. `/readyz` reports the connection *and pending migrations*, so a
  replica that is ahead of the schema refuses traffic instead of failing bookings.
- **Migrations are forward-only and the application never runs them itself**, which
  is what makes the readiness answer meaningful.

## 10. Where it goes next, and where it breaks

**Sharding key: `dealership_id`.** No operation in the domain crosses a dealership
boundary — not booking, not reading, not the diary — so the data partitions along
a line the business already draws.

**Reads scale sideways.** `GET /availability` is advisory, so it can be served from
a replica with no correctness cost; that is a property of the design, not a lucky
accident. Writes cannot: the exclusion constraints are the arbiter and they live on
the primary.

**The first thing to break under load** is contention on one hot slot — eight
o'clock on a Monday — and the levers are already in configuration:
`BOOKING_LOCK_TIMEOUT_MS`, `BOOKING_MAX_CANDIDATE_PAIRS`, `BOOKING_PLAN_ATTEMPTS`.
`scripts/race.ts` is the committed instrument for measuring any change to them.

**Known limitations** are listed in the README rather than discovered: greedy
assignment past the pair cap, no overrun cascade, an outbox with no relay, no bulk
reassignment when a technician calls in sick, stubbed auth.

## 11. Deliberately not built

Out of scope, and said so rather than half-done: multi-service appointments, parts
and loaner cars, customer notifications beyond an outbox row, the OIDC wiring
behind the header principal, and OpenTelemetry tracing — named in the plan as the
first cut line, and cut, because the dependency weight bought little that the
correlation id and the metrics do not already give a reviewer running this
locally. The seam is a single interceptor.

## 12. With another week

1. Replace greedy assignment with a matching pass over the whole candidate set,
   removing the B5 limitation rather than documenting it.
2. An outbox relay, with the delivery semantics written down.
3. Waiting lists: a cancellation is the most valuable event in this domain and
   currently nobody is told about it.
4. The overrun cascade, which is a re-planning problem and deserves its own design.
