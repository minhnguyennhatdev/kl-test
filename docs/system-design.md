# System design — Unified Service Scheduler

Scenario A of the Keyloop technical assessment, backend implementation.
Companion to [`README.md`](../README.md) (how to run it locally) and the
[ADRs](adr/) (why each decision went the way it did).

This document describes the system **as it runs today**. The front end is live at
<https://kl-test.minhnguyen.io.vn>, and it uses this API through its own server.

| The brief asks for | Where it is |
|---|---|
| An architecture diagram | [§3](#3-architecture): the deployed system, then the inside of the API |
| A brief description of each component's role | [§3.3](#33-components-and-their-roles) |
| An explanation of the data flow | [§6](#6-data-flow): a request, a booking, a release, a secret |
| Chosen technologies with justifications | [§7](#7-technology-choices) |
| Observability strategy | [§8](#8-observability) |
| How GenAI assisted the design phase | [§9](#9-how-genai-was-used-in-the-design-phase) |

---

## 1. The problem, honestly stated

A dealership service department sells one thing: **technician hours in a bay**.
Both are scarce, and both are needed for the whole of a job. The brief's second
requirement — *"check for the availability of both a ServiceBay and a qualified
Technician for the entire service duration"* — becomes a check-then-act race as
soon as two service advisors are on the phone at once.

The rest of the scenario is ordinary CRUD. This one sentence is not, and the
system is built around it.

```
Advisor A                          Advisor B
  │ is 09:00 free? ──► yes            │
  │                                   │ is 09:00 free? ──► yes
  │ book 09:00     ──► ok             │
  │                                   │ book 09:00     ──► ok
  ▼                                   ▼
        one technician, two cars, nine o'clock
```

However carefully the application is written, a `SELECT` followed by an `INSERT`
cannot close that window. It is also the shape a code generator produces by
default, which is part of why the system is built around avoiding it.

## 2. What the brief leaves open

The brief is deliberately ambiguous and asks for assumptions to be documented.
This build makes the eighteen below, each with what it would cost to reverse.
`Core` means the schema or the central design decision depends on it; `expensive`
means a rework; `cheap` means a configuration change or a new column.

| # | Ambiguity | Assumption taken | Reverse |
|---|---|---|---|
| ASM-1 | Who picks the technician and bay? | **The system assigns them.** The request carries vehicle, service type, dealership and desired time only — exactly as the brief words it. `preferredTechnicianId` is a soft hint that reorders candidates and never makes an unqualified or busy one eligible. | cheap |
| ASM-2 | Is slot discovery in scope? | **Yes.** `GET /availability` is advisory and may be stale; `POST /appointments` is authoritative. The split is the central architectural idea (§6.2, [ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). | core |
| ASM-3 | Behaviour on conflict | **409 carrying the three nearest viable alternatives**, so an advisor can offer them while the customer is still on the phone. | cheap |
| ASM-4 | Several services per appointment | **One service type per appointment.** A bundle changes duration, the union of required skills and possibly the resource count. | expensive |
| ASM-5 | Where duration comes from | **A fixed property of the service type.** Per-model labour times exist in a real DMS; the override field is reserved on the request and unused. | cheap |
| ASM-6 | Technician concurrency | **Exclusive.** One technician, one vehicle, for the whole duration. | core |
| ASM-7 | Bay occupancy | **The whole duration**, not just lift time. | core |
| ASM-8 | What "qualified" means | **Set containment**: `technician.skills ⊇ serviceType.required_skills`. Certification expiry is a future column, not enforced. | cheap |
| ASM-9 | Opening hours and shifts | **In scope and modelled.** The brief never mentions them; without them the system books a service at 3am on Christmas Day. | core |
| ASM-10 | Multi-day services | **Not supported.** A booking fits inside one opening window and one shift. Bodywork is explicitly excluded. | expensive |
| ASM-11 | Turnaround buffer | **Per dealership, default 0.** Carried in the blocking range, not a second code path (§5). | cheap |
| ASM-12 | Lead time and horizon | **At least 2h ahead, at most 90 days out.** Both configuration. | cheap |
| ASM-13 | Who the caller is | **A service-advisor-facing API.** Auth is stubbed as a header principal carrying a dealership scope; the OIDC seam exists and is not wired. | cheap |
| ASM-14 | Tenancy | **Multi-dealership.** Every query is scoped by `dealership_id`, which is also the documented sharding key (§10). | core |
| ASM-15 | Cancellation | **Any time, free, slot released immediately.** No window, no fee. | cheap |
| ASM-16 | Notifications | **Out of scope**, stubbed behind an `appointment.confirmed` outbox row. | cheap |
| ASM-17 | Vehicle double-booking | **Prevented.** A vehicle cannot be on two ramps at once, at this dealership or any other. Not in the brief; obviously true in the domain. | core |
| ASM-18 | Parts, loan cars, drop-off vs wait | **Out of scope**, named as the integration seam to the Supply domain. | cheap |

Two more rules are not obvious enough to leave unsaid:

- **`NO_SHOW` does not free the slot. Only `CANCELLED` does.** The workshop's time
  was consumed and the customer may still turn up. That asymmetry is a single
  predicate on the exclusion constraints, and it is deliberate.
- **Technician shifts are materialised** as concrete ranges over the booking
  horizon, not evaluated as recurrence rules at query time. Recurrence plus
  exceptions plus daylight saving, evaluated per query, is a correctness minefield.
  Concrete ranges make availability an ordinary range query and keep the tests
  honest.

---

## 3. Architecture

### 3.1 The system as deployed

```
                    browser (service advisor)
                              │ HTTPS
                              ▼
   ┌──────────────────────────────────────────────────────────────────────┐
   │ Cloudflare edge   TLS · DNS · WAF · Access (admin hostnames only)    │
   └──────────────────────────────┬───────────────────────────────────────┘
                                  │ outbound-only tunnel: no inbound port is
                                  │ open on the server except SSH
   ┌──────────────────────────────┼───────────────────────────────────────┐
   │ single VPS · K3s             ▼                                       │
   │                     cloudflared  ×2                                  │
   │                              │                                       │
   │                     Traefik ingress   (routes by Host header)        │
   │                              │                                       │
   │   namespace kl-test ─────────┼───────────────────────────────────    │
   │   (default-deny network)     ▼                                       │
   │                     kl-test-ui  ×2    Next.js: pages + same-origin   │
   │                              │        proxy for /api/v1/*            │
   │                              │ cluster network only                  │
   │                              ▼                                       │
   │                     kl-test-api ×2    NestJS: scheduling API         │
   │                              │        migrate / seed run as Jobs     │
   │                              │                                       │
   │   namespace database ────────┼───────────────────────────────────    │
   │   (admits labelled           ▼                                       │
   │    namespaces only)  PostgreSQL 16    shared server, db "keyloop"    │
   │                                       the invariant lives here       │
   │                                                                      │
   │   platform: Flux (GitOps) · External Secrets ◄── Infisical           │
   └──────────────────────────────────────────────────────────────────────┘
          ▲ pulls desired state                ▲ pulls images
          │                                    │
   GitHub: k8s repo (manifests,           GHCR: kl-test, kl-test-ui
   Helm charts, image tags)               (built by GitHub Actions)
```

There are two properties the diagram is meant to make obvious:

- **The API has no public address.** Only the UI is routed from the internet. The
  browser calls `/api/v1/*` on the UI's own origin, and the Next.js server
  forwards that over the cluster network. The API therefore needs no CORS
  policy, and its operational endpoints (`/metrics`, `/readyz`, `/harness`) are
  never exposed.
- **Nothing on the server accepts inbound HTTP.** `cloudflared` dials out to
  Cloudflare, so the firewall allows SSH only. Cloudflare terminates TLS and
  provides the WAF and DDoS protection. The admin tools (cluster dashboard,
  pgAdmin, the secrets manager) sit on separate hostnames behind Cloudflare
  Access, which uses identity-provider login. The scheduler UI itself is public.

### 3.2 Inside the API

```
                    ┌───────────────────────────────────────────┐
   UI proxy ───────►│  SchedulingController   AvailabilityCtrl  │  HTTP, Zod-validated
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
                    │  EXCLUDE constraints: the arbiter         │
                    └───────────────────────────────────────────┘
```

`domain/` is pure on purpose. That is what lets 160 unit tests run in about 300ms
with no Docker: nothing in there reads a clock or a database. The clock is
injected (`IClock`), so lead time, booking horizon and daylight-saving behaviour
are deterministic under test, with no need to "re-run it in March". The layering
and the one dependency rule are in [ADR 0001](adr/0001-layering.md).

### 3.3 Components and their roles

| Component | Role | Why it is a separate piece |
|---|---|---|
| **Cloudflare edge** | Public DNS and TLS for `*.minhnguyen.io.vn`. Adds WAF and DDoS protection, and puts Cloudflare Access in front of admin hostnames. | Keeps certificates, edge security and identity off the server. |
| **cloudflared** (2 replicas) | Holds an outbound tunnel to Cloudflare and hands requests to Traefik. | It is the only way in, so the server has no open HTTP port. |
| **Traefik** | Ingress controller. Routes each request to a Service by its `Host` header. | Adding a hostname is one Ingress object and needs no Cloudflare change, because a wildcard route already points at Traefik. |
| **kl-test-ui** (Next.js, 2 replicas) | Serves the advisor screens. `app/api/v1/[...path]/route.ts` is a same-origin proxy that forwards to the API at `SCHEDULER_API`, read at runtime. | Keeps the API private, and lets one image work in every environment. |
| **kl-test-api** (NestJS, 2 replicas, PDB `minAvailable: 1`) | All business rules: reference data, availability, booking, rescheduling and cancellation. Exposes health, readiness and metrics. | Stateless, so it scales horizontally and correctness is left to the database. |
| **migrate Job** | Applies the forward-only SQL migrations shipped in the image. Runs as a Helm `pre-install`/`pre-upgrade` hook. | The app never migrates itself, so new pods only start once their schema exists (§8.4). |
| **seed Job** | Loads demo dealerships, technicians, bays and vehicles with fixed ids. Runs once, after the first install. | Gives demos and the video script stable data. |
| **PostgreSQL 16** (shared server, `database` namespace) | System of record. The `EXCLUDE` constraints make a double booking unrepresentable. Each app gets its own database and role (here `keyloop`). | One small server for the whole cluster. Only namespaces labelled `postgres-access` can reach it. |
| **Flux** | GitOps. Reconciles the cluster against the `k8s` repo every minute, watches GHCR for new semver tags, and commits tag bumps back to git. | Git is the only way to change what runs, and every deploy is a commit. |
| **Infisical** (self-hosted) | Secrets manager with a web UI. Holds `DATABASE_URL`, `DB_PASSWORD` and the Postgres superuser password. | Secret values never live in git or in CI. |
| **External Secrets Operator** | Copies an Infisical folder into a Kubernetes Secret and keeps it in sync. | Charts can reference a secret by name in `values.yaml` without knowing where it is stored. |
| **GitHub Actions + GHCR** | Lint, typecheck, unit tests and integration tests (Testcontainers). Then builds the image, tags it `X.Y.Z` and pushes the git tag `vX.Y.Z`. | Nothing reaches the registry without passing the suites. |

---

## 4. The decision everything else follows from

The invariant lives in the schema, as PostgreSQL `EXCLUDE` constraints over
`tstzrange`:

```sql
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (vehicle_id     WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

A double-booked technician, bay or vehicle is **unrepresentable**. That holds for
writes from this service, a future admin tool, a migration, a replica, or a
developer in `psql` at 2am. Correctness stops being something every code path has
to remember.

The alternatives, and why they were rejected
([ADR 0002](adr/0002-exclusion-constraints.md)):

| Approach | Verdict |
|---|---|
| `SELECT` then `INSERT` | Broken. The race above. |
| `SELECT … FOR UPDATE` on resource rows | Correct, but the invariant lives in a lock every future code path must remember to take. |
| `SERIALIZABLE` | Correct, but pushes retry handling into every caller and taxes unrelated work. |
| **GiST `EXCLUDE`** | The invariant is a property of the data. Chosen. |

Two consequences run through the whole codebase:

- **Ranges are half-open `[start, end)`.** 09:00–10:00 and 10:00–11:00 are
  adjacent, not overlapping. With `[]`, every back-to-back booking in the
  workshop would be rejected, which is the kind of bug that looks like "the
  system is being difficult".
- **The resource is held for the *blocking* range**, while the customer is told
  the *service* range. The blocking range is the service plus the dealership's
  turnaround buffer. Each range gets its own column pair, and a `CHECK` ensures
  the blocking range covers the service range.

## 5. The data model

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

`appointment` holds the scenario's "Confirmed Appointment Record". It associates
a customer, a vehicle, a service type, **one technician and one bay** over a
half-open interval, with a status.

Four things about it are deliberate, and none of them is obvious.

**Two ranges, one stored as a range.** `service_starts_at` / `service_ends_at` is
what the customer is told. `slot tstzrange` is what the resources are blocked
for: the service *plus* the dealership's turnaround buffer. The exclusion
constraints operate on `slot`. A 15-minute turnaround is therefore enforced by
the same mechanism as overlap itself, not by a second code path that someone can
forget. A `CHECK` requires `slot` to contain the service range, so the two cannot
drift apart.

**Bounds are constrained, not just a convention.** `CHECK (lower_inc(slot) AND
NOT upper_inc(slot))` makes the database reject any row that is not half-open.
Inclusivity is the most dangerous detail in interval code: make the upper bound
inclusive and every back-to-back booking in the workshop is refused. So it is
enforced rather than remembered.

**Skills and capabilities are arrays with GIN indexes**, and qualification is set
containment (`@>`). A join table would be more usual and would buy nothing here:
these sets are tiny, read on every availability query, and never queried from the
other direction. They are `text[]` rather than an enum on purpose. A status is a
closed set this system owns, whereas skills are a business vocabulary that grows,
and a new certification should not need a migration. The price is that a
misspelled skill is stored happily and silently matches nothing.

**A blackout names exactly one resource**, guarded by
`CHECK (num_nonnulls(technician_id, service_bay_id) = 1)`, instead of carrying a
polymorphic `resource_type` + `resource_id` pair. Real foreign keys survive.
Because a blackout is the same interval type as an appointment, availability
subtracts both with one code path.

One detail reaches outside the dealership: **VIN is globally unique.** A physical
vehicle exists once, whichever dealership services it. That is what makes the
vehicle overlap constraint meaningful across tenants (ASM-17).

---

## 6. Data flow

### 6.1 A request, from browser to row

```
browser ──HTTPS──► Cloudflare ──tunnel──► cloudflared ──► Traefik
   ──Host: kl-test.minhnguyen.io.vn──► kl-test-ui :3001
        page?        rendered by Next.js, returned
        /api/v1/*    route.ts strips hop-by-hop headers, forwards to
                     http://kl-test-api:3000  (30s upstream timeout)
   ──► kl-test-api   correlation id assigned or accepted · principal header → scope
                     Zod validates · service applies policy · repository runs SQL
   ──► PostgreSQL    constraints accept or refuse the write
   ◄── JSON or RFC 9457 problem+json, x-correlation-id echoed, back the same way
```

Network policies enforce this path rather than merely allowing it:

- `kl-test` is default-deny.
- Ingress is admitted from Traefik and from within the namespace.
- Egress goes to DNS and to the `database` namespace on 5432.
- The database namespace admits only namespaces labelled `postgres-access`.

### 6.2 The two halves of the API

```
GET    /api/v1/reference                       one read; scoped by the header

GET    /api/v1/dealerships/{id}/availability   advisory; may be stale; paged
       ↳ full slots are listed at capacity 0, not dropped
POST   /api/v1/appointments                    Idempotency-Key required
GET    /api/v1/appointments                    window, status, technician, VIN; paged
GET    /api/v1/appointments/{id}
PATCH  /api/v1/appointments/{id}               reschedule
POST   /api/v1/appointments/{id}/cancellation  retry-safe

GET    /healthz  /readyz  /metrics  /openapi.json  /harness   outside the prefix,
                                                              cluster-internal
```

Both lists take `limit` and `offset` and answer with a `page` object carrying
`limit`, `offset` and `total`. The total describes the filter, not the page, so a
client can tell a short day from a short page. It is still reported when the
offset lands past the end.

Failures are RFC 9457 problem+json with a stable machine-readable `type`, because
a booking client has to tell them apart without reading English. The full list of
slugs is in the README; the split that matters is in §6.4. The document at
`/openapi.json` is generated from the same Zod schemas that validate requests, so
it cannot describe an API this service does not serve
([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)).

The first route is **reference** rather than advisory: nothing in it goes stale
between read and write, and nothing is decided by it. It exists because the
alternative is a client that hard-codes dealership ids, service codes and VINs,
which is how a client and the database quietly stop agreeing.

It is one read rather than three, and it takes its scope from the principal header
alone. There is no path parameter that could disagree with the header, so the
route can never return a 403. A caller that sends no scope gets the list of
dealerships it could claim, which is how a client bootstraps (ASM-13). `search`
narrows vehicles only. The other lists are small and closed, while vehicles are
the one collection a real dealership cannot fit in a dropdown.

**Reads are advisory. Writes are authoritative.**
([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md))

`GET /availability` is explicitly allowed to be stale. Two advisors reading the
same slot are both told it is free, and one of them loses at the write. Pretending
otherwise would mean locking on read, which turns a browsing screen into a
contention point.

It returns the **whole grid**, with full slots included at `capacity: 0`.
Dropping them would collapse two different answers into one: an advisor who
cannot see 10:00 cannot tell a booked bay from a closed workshop, and that is
exactly what the customer on the phone is asking. The empty grid is reserved for
the case where it really is the only honest answer: the dealership has nobody
qualified, or no capable bay, for that job at all. The write path reports that
case as a 422, not a 409.

It answers in a **fixed number of queries, whatever the window**: five, whether
the window is an hour or a fortnight. Every shift, booking and blackout touching
the window is fetched once and subtracted in memory. The naive approach, querying
the database once per candidate start, takes several hundred round trips for a
fortnight at half-hour granularity. A test asserts that an hour and a week issue
the same number of queries.

Candidate starts are anchored to the **dealership's opening time**, not the
caller's clock. A 30-minute granularity therefore offers 08:00, 08:30, 09:00: the
times a service advisor says out loud.

### 6.3 Booking, step by step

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

Five details here are not obvious, and each took some effort to learn:

- **`SAVEPOINT` per attempt.** In Postgres a constraint violation aborts the whole
  transaction. Without a savepoint the second candidate dies with `25P02`, and
  the booking fails while capacity sits free.
- **The idempotency key is claimed inside the booking transaction**
  ([ADR 0004](adr/0004-idempotent-booking.md)). That is the whole mechanism: a
  rolled-back booking releases its key, and a concurrent duplicate blocks on the
  unique index instead of racing. `@nestjs/idempotency` keeps keys in its own
  store, so it cannot do this.
- **A finished key is read before any of that.** The claim happens only after
  candidate resolution, so without the early read, a retry of the booking that
  took the last pair would be refused by the planner. The planner cannot tell a
  retry from a rival. The early read cannot see an uncommitted claim, so it
  doesn't weaken the previous point. This was found by
  [capturing the evidence](scenarios.md#4--what-capturing-this-found), not by a
  test.
- **Running out of pairs must roll back**, not return. Returning commits the
  transaction, and the claimed key with it. The caller's own legitimate retry
  would then be refused for ever as "already in flight".
- **Don't queue for a contended pair.** An insert blocked on another booking's
  uncommitted row is waiting for one technician while four others may be free. A
  short `lock_timeout` turns that wait into `55P03`, which the loop reads as "try
  the next pair". Lowering it from 1500ms to 500ms cut a 12-way race from 8–10
  seconds to under two, with *more* bookings succeeding.

### 6.4 The ways a write loses, and what each becomes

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

A refusal that only says "no" makes the caller guess, so a `409` carries the
three nearest bookable starts. A vehicle clash deliberately carries none.
Availability knows about technicians and bays, not about where that car already
is, so any suggestion could fail for the same reason.

The **422/409 split** is the one a client most needs. 422 means *never*: nobody
here holds that skill, or the dealership is shut. 409 means *not then*. A client
that cannot tell them apart either gives up too early or retries for ever.

### 6.5 A release, from commit to running pod

```
git push main (kl-test)
  └─► GitHub Actions
        verify: lint · typecheck · unit+property · integration (Testcontainers PG)
        image : next version = existing vX.Y.Z on HEAD, else latest tag + 1 patch
                build → ghcr.io/…/kl-test:X.Y.Z → push git tag vX.Y.Z
  └─► Flux image-reflector   polls GHCR every 1m, policy semver >=1.0.0
  └─► Flux image-automation  commits "Deploy X.Y.Z" to the k8s repo
        (rewrites the line marked {"$imagepolicy": …} in the HelmRelease)
  └─► Flux kustomize         applies the new revision
  └─► Flux helm              helm upgrade kl-test-api
        hook −20  ExternalSecret  refresh env Secret from Infisical
        hook   0  migrate Job     forward-only SQL; a failure stops the upgrade
        rolling update            new pods take traffic only once /readyz is green
        not Ready in time?        remediation rolls back to the previous release
```

A new minor or major version is a GitHub release `vX.Y.0`; every push after that
is the next patch. Each step leaves a record: the git tag, the image, the deploy
commit in the `k8s` repo, and the Helm revision. Rolling back means reverting one
commit.

### 6.6 Configuration and secrets

All environment variables for the API, migrate and seed containers are listed in
one place, `helm/kl-test-api/values.yaml` in the `k8s` repo. Each entry is either a
plain value or a reference by name:

```yaml
env:
  DATABASE_URL: {infisical: DATABASE_URL}   # value lives in Infisical, prod /kl-test
  DB_PASSWORD:  {infisical: DB_PASSWORD}
  BOOKING_LOCK_TIMEOUT_MS: "500"            # plain value, reviewed in git
```

The secret path runs Infisical folder → External Secrets (refreshed every minute)
→ Secret `kl-test-api-env` → `secretKeyRef` on the container. Adding a secret
means creating it in Infisical and adding one line to `env`. On the API side,
`configs/` validates the whole environment with Zod at startup, so a bad value
crashes the container at boot instead of surfacing mid-booking.

---

## 7. Technology choices

### Application

| Choice | Why |
|---|---|
| **NestJS 12 / TypeScript, ESM, Node 24** | Matches Keyloop's stated Node + TypeScript stack. Dependency injection makes the port/adapter boundaries real rather than aspirational. |
| **`@nestjs/platform-node` adapter** | The fastest of the three Nest HTTP adapters, and the default from v13. |
| **PostgreSQL 16** | `tstzrange` + `btree_gist` exclusion constraints make the core invariant declarative. **This is the reason for the database choice**, not a default: MySQL has no exclusion constraints, and a document store has no cross-document invariant. |
| **Kysely**, not an ORM | None of TypeORM, Drizzle, Mongoose or Sequelize models `tstzrange` or `EXCLUDE`, and each would have needed raw SQL for the one query that matters. Kysely is a typed query builder with no hidden behaviour and clean `SAVEPOINT` / transaction control. |
| **Plain SQL migrations**, own runner | Constraints and range types are written as SQL anyway. Forward-only, shipped inside the image, applied by a separate Job. |
| **Zod** | One schema for runtime validation, TypeScript types and the OpenAPI document. |
| **OpenAPI from Zod**, not `@nestjs/swagger` | Swagger would need a second, decorator-based description of every payload. Generating from the live schemas turns a mismatch into a compile error, and a test fails if the committed document drifts. |
| **Luxon** | Opening hours are dealership-local wall-clock times; instants are UTC. Durations are added in absolute time, so a two-hour job across a DST boundary occupies two real hours. |
| **Vitest + fast-check + Testcontainers** | Property tests suit interval arithmetic. The invariant under test *is* a PostgreSQL feature, so integration tests run against a real PostgreSQL rather than a fake. |
| **Pino + Prometheus client** | Self-hosted and vendor-neutral (§8). |
| **Next.js 16 / React 19** (UI) | A server is needed anyway for the same-origin proxy, and Next.js provides one alongside the pages. `output: 'standalone'` keeps the image small. |

### Platform

| Choice | Why |
|---|---|
| **K3s, single node** | Full Kubernetes API at the footprint of one small VPS (2 vCPU, 4 GB). Ships Traefik, CoreDNS, local-path storage and a NetworkPolicy controller, so there is no add-on sprawl. The node is a single point of failure, which is accepted for an assessment workload (§10). |
| **Cloudflare Tunnel** | No public ingress ports, and no certificates to manage on the server. Edge WAF, DDoS protection and Access come with it. A wildcard route means a new hostname needs only an Ingress. |
| **Traefik** | Bundled with K3s and configured through standard `Ingress` objects, so charts stay portable. |
| **Flux** (GitOps) | The cluster pulls its state from git, so CI never holds cluster credentials. Image automation turns "a tested image exists" into a reviewed, revertible commit. |
| **Helm charts in the `k8s` repo** | One chart per app. Hooks give the ordering a deploy needs: secrets, then migrations, then pods, then seed. |
| **GitHub Actions + GHCR** | Next to the code. `GITHUB_TOKEN` is enough to publish images and tags, so no extra credentials are needed. |
| **Infisical + External Secrets Operator** | A web UI for people and a CRD for the cluster. Secrets stay out of git, and charts reference them by name. Self-hosted, so values never leave the server. |
| **Shared PostgreSQL server** | One instance per cluster, with one database and role per app. This avoids spending scarce memory on a server per service. |

## 8. Observability

The strategy: **every signal is self-hosted, vendor-neutral, and readable with the
tools a reviewer already has.** Logs answer "what happened to this request",
metrics answer "is this getting worse", and health checks let the platform act on
the answer without a human.

### 8.1 Logs

- **Structured JSON to stdout with Pino.** In the cluster these are the
  container logs (`kubectl logs`, or the cluster dashboard). Nothing in the app
  knows where logs go, so adding a collector later requires no code change.
- **Context on every line.** Every line emitted while handling a request carries
  its `correlationId` and `dealershipId`, via `AsyncLocalStorage` rather than by
  passing a logger through every function signature.
- **The correlation id is end-to-end.** It is accepted from the caller, echoed in
  `x-correlation-id`, and repeated in every problem+json body. A failing request
  in the UI therefore leads straight to its log lines.
- **PII redacted once.** Customer name, email and phone are redacted at the root
  logger, not at each call site. The startup config is never logged, because it
  contains a database URL with credentials.

### 8.2 Metrics

`GET /metrics` serves Prometheus format. Every route has RED metrics (rate,
errors, duration), labelled with the route *pattern*: putting an appointment id
in a label creates one time series per booking, which is how instrumentation
takes out its own monitoring. On top of that are the numbers an on-call engineer
would actually page on:

| Metric | What a change in it means |
|---|---|
| `booking_conflicts_total{reason}` | `slot-unavailable` rising means availability is going stale; `no-bay-available` means one resource is hot. Different pages. |
| `appointments_created_total{service_type}` | The business number. |
| `availability_search_duration_seconds` | The read path, which is the one customers feel. |
| `bay_utilisation_ratio{dealership}` | Sold bay-minutes over sellable bay-minutes, per dealership, computed in *its* time zone. |

The endpoint is reachable only inside the cluster. No Prometheus server is
deployed yet; adding one is the first item in §8.6.

### 8.3 Tracing

**Deliberately cut** ([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)).
The path is one UI proxy hop, one service and one database. A correlation id
already answers what a trace would, at a tenth of the dependency weight. The seam
is a single interceptor, and OpenTelemetry goes there when a second service
appears.

### 8.4 Health, readiness and safe rollouts

- **`/healthz` has no dependencies.** It backs the startup and liveness probes,
  because restarting the container cannot fix PostgreSQL.
- **`/readyz` checks the connection *and pending migrations*.** A pod that is
  ahead of the schema stays out of the Service instead of failing bookings. This
  only means something because the application never migrates itself.
- **The platform acts on these.** A rolling update waits for readiness. Two
  replicas plus a PodDisruptionBudget keep one pod serving during node
  maintenance. Flux rolls a release back if it never becomes Ready.

### 8.5 Platform signals

- **Deploys:** Flux records every reconciliation as a Kubernetes event and as
  `Ready` conditions on `HelmRelease`, `Kustomization` and `ImagePolicy`. The
  `k8s` repo's git log is the deploy history.
- **Edge:** Cloudflare analytics show request volume, status codes and WAF
  actions for the public hostname without touching the server.
- **CI:** GitHub Actions keeps a per-commit record of which suites ran and which
  image they produced.

### 8.6 Next steps, in order

1. A Prometheus with a ServiceMonitor or scrape annotation on the API, plus alert
   rules on the `slot-unavailable` share of bookings and on `/readyz` failures.
2. Log shipping (Loki or Vector) so logs survive pod restarts.
3. OpenTelemetry at the interceptor seam, once a second service joins the path.

---

## 9. How GenAI was used in the design phase

GenAI was used throughout. Its most valuable contribution came **before any code
existed**, when it was directed as a design adversary rather than a code
generator. The dated, unedited log of what was asked, what came back, the verdict
and how each verdict was checked is in [`ai-collaboration.md`](ai-collaboration.md).
This section summarises the design-phase part.

**1. Decomposing the brief.** The model was given the scenario and asked to break
it apart, not to build it. It enumerated 36 concrete scenarios across happy
paths, conflicts, calendar edges, lifecycle, validation, operations and failure
modes. It also surfaced 18 ambiguities, each with a recommended default. Those
became [`build-plan.md`](build-plan.md), the assumption register in §2, and the
scenario matrix in [`scenarios.md`](scenarios.md).

**2. Changing the build order.** That analysis identified the check-then-act race
as the only genuinely hard problem in the scenario. The schema invariant (§4)
therefore moved to the first milestone, ahead of all application code. The race
is invisible to sequential tests, so finding it in design rather than in a demo
was the main payoff.

**3. Weighing alternatives explicitly.** For each major decision the model laid
out the options and their failure modes, and the reasoning that survived was
written up as an ADR. Examples: application locking vs `SERIALIZABLE` vs
exclusion constraints; ORM vs query builder; `@nestjs/idempotency` vs a
transactional key; `@nestjs/swagger` vs generating OpenAPI from Zod. Rejected
options are recorded with their reasons so nobody re-litigates them.

**4. Writing down traps before writing code.** Known Postgres pitfalls, such as
`25P02` after a constraint violation without a `SAVEPOINT`, were recorded in
`AGENTS.md` during design. They were then built in correctly, not debugged later.

**5. Treating the model's reasoning as a hypothesis.** The rule throughout:
*no business rule is accepted until a test exists that fails when that rule is
removed.* The clearest design-phase example came while rescheduling was being
designed. The model produced a coherent, specific MVCC argument that moving an
appointment within its own slot would violate the exclusion constraint, and
proposed a two-statement workaround. A twenty-line probe against a real
PostgreSQL showed the argument was wrong: constraints are checked against
*other* rows. The workaround was never written
([ADR 0005](adr/0005-moving-an-appointment.md)).

**6. Rejecting generated defaults.** The framework scaffold wired in a hosted
telemetry service and told future agents to ask for an account. That was a design
decision nobody had made deliberately, so it was removed and replaced with the
self-hosted strategy in §8.

**7. The platform, designed the same way.** The deployment in §3.1 was built with
an AI coding agent working under explicit constraints:

- never print or commit secrets;
- never change SSH or the firewall without a confirmed second session;
- show any destructive command before running it;
- check current upstream documentation and pin every version, rather than trust
  memory.

The agent proposed the shape: tunnel instead of open ports, GitOps instead of CI
holding cluster credentials, secrets referenced by name. Each step was verified
against the running cluster, not accepted on description. Examples: probing that
the server answers on no public port but SSH, that admin hostnames redirect to
Cloudflare Access, and that a key added in Infisical appears in the pod's Secret.

**What it did not do** was decide. Every assumption in §2, every ADR and every
trade-off in this document was a human call, made after the model had argued the
alternatives. The model's output was treated as a draft, and a test or a probe
had the final word.

---

## 10. Where it goes next, and where it breaks

**Sharding key: `dealership_id`.** No operation in the domain crosses a dealership
boundary — not booking, not reading, not the diary — so the data partitions along
a line the business already draws.

**Reads scale sideways.** `GET /availability` is advisory, so it can be served
from a replica with no correctness cost. That is a property of the design, not a
lucky accident. Writes cannot scale this way: the exclusion constraints are the
arbiter, and they live on the primary.

**The API tier scales today.** It is stateless, so `replicaCount` is the whole
change. All correctness is in the database, so more replicas can produce more
409s but never a double booking.

**The first thing to break under load** is contention on one hot slot, such as
eight o'clock on a Monday. The levers are already configuration:
`BOOKING_LOCK_TIMEOUT_MS`, `BOOKING_MAX_CANDIDATE_PAIRS` and
`BOOKING_PLAN_ATTEMPTS`. `scripts/race.ts` is the committed instrument for
measuring any change to them.

**The deployment's own limits.** It runs on one node with one PostgreSQL
instance, so the node is a single point of failure. Moving to production would
mean:

- managed or replicated PostgreSQL with point-in-time recovery;
- at least three nodes;
- off-host backups of both databases and of the secrets manager's encryption
  key.

Nothing in the charts or the application assumes a single node.

**Known limitations** are listed in the README instead of being left to be
discovered: greedy assignment past the pair cap, no overrun cascade, an outbox
with no relay, no bulk reassignment when a technician calls in sick, and stubbed
auth.

## 11. Deliberately not built

These are out of scope and declared as such, rather than half-done:

- multi-service appointments;
- parts and loaner cars;
- customer notifications beyond an outbox row;
- the OIDC wiring behind the header principal;
- OpenTelemetry tracing (§8.3).

## 12. With another week

1. Replace greedy assignment with a matching pass over the whole candidate set,
   removing the B5 limitation instead of documenting it.
2. An outbox relay, with the delivery semantics written down.
3. Waiting lists. A cancellation is the most valuable event in this domain, and
   currently nobody is told about it.
4. The overrun cascade, which is a re-planning problem and deserves its own design.
5. Prometheus scraping and alerting (§8.6), plus off-host database backups.
