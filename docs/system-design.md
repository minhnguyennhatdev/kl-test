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

## 2. The decision everything else follows from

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

## 3. Shape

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

`domain/` is pure on purpose: 159 unit tests run in about 300ms with no Docker,
which is only possible while nothing in there reads a clock or a database. The
clock itself is injected (`IClock`), so lead time, booking horizon and
daylight-saving behaviour are deterministic under test rather than "re-run it in
March".

## 4. The two halves of the API

**Reads are advisory. Writes are authoritative.**
([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md))

`GET /availability` is explicitly allowed to be stale. Two advisors reading the
same slot are both told it is free, and one of them loses at the write. Pretending
otherwise would mean locking on read, which turns a browsing screen into a
contention point.

It answers in a **fixed number of queries whatever the window**: five, regardless
of whether you ask for an hour or a fortnight. Every shift, booking and blackout
touching the window is fetched once and subtracted in memory. The naive shape —
ask the database once per candidate start — is several hundred round trips for a
fortnight at half-hour granularity, and a test asserts the counts are equal for an
hour and for a week.

Candidate starts are anchored to the **dealership's opening time**, not the
caller's clock, so a 30-minute granularity offers 08:00, 08:30, 09:00: the times a
service advisor says out loud.

## 5. Booking, step by step

```
POST /appointments
  │
  ├─ scope check ─────────────── 403 if booking into another dealership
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

Four details that are not obvious, each of which cost something to learn:

- **`SAVEPOINT` per attempt.** In Postgres a constraint violation aborts the whole
  transaction; without a savepoint the second candidate dies with `25P02` and the
  booking fails while capacity sits free.
- **The idempotency key is claimed inside the booking transaction**
  ([ADR 0004](adr/0004-idempotent-booking.md)). That is the whole mechanism: a
  rolled-back booking releases its key, and a concurrent duplicate blocks on the
  unique index rather than racing. `@nestjs/idempotency` keeps keys in its own
  store and therefore cannot do this.
- **Running out of pairs must roll back**, not return. Returning commits the
  transaction — and with it the claimed key — so the caller's own legitimate retry
  would be refused for ever as "already in flight".
- **Don't queue for a contended pair.** An insert blocking on another booking's
  uncommitted row is waiting for one technician while four others may be free. A
  short `lock_timeout` turns that wait into `55P03`, which the loop reads as "try
  the next pair". Lowering it from 1500ms to 500ms took a 12-way race from 8–10
  seconds to under two, with *more* bookings succeeding.

## 6. The four ways a write loses, and what each becomes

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

## 7. Running it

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

## 8. Where it goes next, and where it breaks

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

## 9. Deliberately not built

Out of scope, and said so rather than half-done: multi-service appointments, parts
and loaner cars, customer notifications beyond an outbox row, the OIDC wiring
behind the header principal, and OpenTelemetry tracing — named in the plan as the
first cut line, and cut, because the dependency weight bought little that the
correlation id and the metrics do not already give a reviewer running this
locally. The seam is a single interceptor.

## 10. With another week

1. Replace greedy assignment with a matching pass over the whole candidate set,
   removing the B5 limitation rather than documenting it.
2. An outbox relay, with the delivery semantics written down.
3. Waiting lists: a cancellation is the most valuable event in this domain and
   currently nobody is told about it.
4. The overrun cascade, which is a re-planning problem and deserves its own design.
