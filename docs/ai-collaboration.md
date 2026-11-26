# AI collaboration log

Dated entries written while building, not reconstructed afterwards. Each one
records what was asked, what came back, the verdict, and — the part that matters —
how it was verified independently.

**Working rule:** no business rule is accepted until a test exists that fails when
that rule is removed.

---

## 2026-11-26 · Design before code

**Approach:** the AI was used first as a design adversary, not a code generator.
Before any scaffolding, it decomposed the scenario's three core requirements,
enumerated 36 concrete scenarios across happy paths, conflicts, calendar edges,
lifecycle, validation, operations and failure modes, and surfaced 18 ambiguities in
the brief with a recommended default for each.

**Verdict:** accepted. The output became `docs/build-plan.md` and the assumption
register, and it changed the build order — the schema invariant moved to M1, ahead
of all application code, because the analysis identified the check-then-act race as
the only genuinely hard problem in the scenario.

**Why this matters more than the code:** the race is invisible to sequential tests.
Finding it in design rather than in a demo is the whole difference.

---

## 2026-11-26 · The check-then-act race

**Problem:** requirement 2 reads *"Before confirming, check for the availability of
both a ServiceBay and a qualified Technician."* Implemented literally that is
`SELECT` then `INSERT`, which lets two concurrent requests book the same slot.

**Decision taken (ADR 0002):** reject application-level locking; put the invariant
in the schema as three GiST `EXCLUDE` constraints over a `tstzrange`.

**How it was verified:** `test/integration/appointment-constraints.int-spec.ts`
runs against a real PostgreSQL with *no application code involved*. Twelve
simultaneous inserts for one slot produce exactly one row and eleven `23P01`s. A
second test holds two open transactions and shows the loser blocking on the
uncommitted row rather than reading stale availability.

**Known trap documented for M3:** in Postgres a constraint violation aborts the
whole transaction, so retrying the next candidate technician needs a `SAVEPOINT`.
Without one the retry fails with `25P02`. Recorded in `AGENTS.md` so it is caught
at review time rather than discovered at runtime.

---

## 2026-11-26 · Caught in the generated scaffold — hosted telemetry

**What happened:** `nest new` scaffolded the project with `@nestjs/observe` wired
into `AppModule`, pointing at a hosted telemetry service, plus `AGENTS.md` guidance
telling future agents to prompt for an account.

**Verdict:** rejected and removed. The brief asks for an observability *strategy* a
reviewer can run locally. Signing up for an external service is not that, and
sending an assessment's telemetry to a third party is not a decision to make by
default. Replaced with a self-hosted, vendor-neutral plan: Pino to stdout,
Prometheus metrics, OpenTelemetry traces. `AGENTS.md` was rewritten accordingly.

**Generalisation:** generated defaults are a form of AI output too, and they carry
decisions nobody made deliberately.

---

## 2026-11-26 · Caught in my own verification — a test that proved nothing

**What happened:** the two-transaction contention test gave the second transaction
a different technician, a different bay *and* a different vehicle, then asserted it
would be rejected. Nothing was in contention, so it legitimately inserted and the
test failed.

**Verdict:** the schema was right; the test was wrong. Fixed by leaving the
technician shared and varying only the bay and vehicle, so the technician invariant
is the single thing being exercised.

**Why it is in this log:** it is the cheapest possible illustration of the rule
above. A test that passes for the wrong reason is worse than no test, and the only
way to catch it is to run it and read the failure rather than trusting that green
means correct. This one went the other way — it failed for the right reason.

---

## 2026-11-26 · Environment problems that would have been blamed on the code

Two failures during M0 looked like application bugs and were not. Both are recorded
because "the AI wrote broken code" is the wrong conclusion in each case.

1. **`role "keyloop" does not exist`.** A PostgreSQL installed on the host already
   owned `127.0.0.1:5432`, so `localhost:5432` resolved to it and the compose
   container was bypassed entirely. Fixed by publishing on `5433` by default, with
   the reason written into `docker-compose.yml` so the next person does not spend
   the same twenty minutes.
2. **`Cannot read properties of null (reading 'edgesOut')`.** An npm 10.9.8
   dependency-resolution bug on the Vitest peer graph, not a bad dependency list.
   Fixed by moving to Node 24 / npm 11 and pinning it in `.nvmrc`.

---

## 2026-11-26 · Readiness that could lie

**What happened:** the first compose file started the API directly against
PostgreSQL. It passed locally only because migrations had already been applied from
the host; on a clean machine the API would have come up against an empty schema.

**Verdict:** corrected. A one-shot `migrate` service now runs to completion before
the API starts, and the application deliberately does not migrate itself — `/readyz`
reporting pending migrations is only meaningful if a replica cannot silently fix
them on the way up.

**How it was verified:** `docker compose down -v` followed by
`docker compose up --build`, from an empty volume.

---

## 2026-11-26 · M2 — proving the tests can fail

**Context:** the domain layer landed with 102 passing tests on the first run. That
is exactly when a suite deserves least trust: tests written alongside the code they
check tend to encode the same misunderstanding twice.

**What was done:** a deliberate regression. `TimeSlot.overlaps()` was changed from
`<` to `<=` — the classic half-open mistake, and one that would reject every
back-to-back booking in the workshop while passing any test that only looks at
clearly separated slots.

**Result:** three tests went red, including the property test asserting that
adjacent slots never overlap, however they are sized. Reverted.

**Why this is the habit and not the exception:** the rule for this project is that
no business rule is accepted until a test exists that fails when the rule is
removed. Running the suite is not the verification; watching it fail for the right
reason is.

---

## 2026-11-26 · Structure, twice reconsidered

**What changed:** the first layout put `domain/`, `application/`, `infrastructure/`
and `api/` at the root of `src`. It made the dependency rule obvious, and it fought
the framework — `nest g module` creates feature folders, modules are the unit of
dependency injection, and every change to one feature was spread across four
distant directories.

**Decision:** feature modules at the root, layers inside the module that has them.
The dependency rule survived the move and got narrower: `scheduling/domain` may
import `common/errors` and `common/time`, and nothing else.

**Then it changed again, and that is the more useful entry.** The team has a house
NestJS kit in production. A structure I can defend is worth less than one the
reviewer already reads fluently, so the project moved onto it: `commons/`,
`configs/`, `databases/<engine>/`, `modules/<feature>/`, path aliases, the
`RootModules` / `FeatureModules` split, `ROUTER`, `appConfig(app)`, and the
interface + `Symbol` + `implements/` provider idiom.

What did **not** change is the one property the codebase cannot give up: the
domain stays pure, now at `modules/scheduling/domain/`, importing `@commons` and
nothing else. The kit has no feature whose rules are worth isolating, so the folder
extends the convention rather than contradicting it.

Three of the kit's choices were deliberately not copied, and each is written down
in [ADR 0001](adr/0001-layering.md) rather than silently dropped: `baseUrl`
(deprecated in TypeScript 6), `process.env.X || 'default'` (replaced by the same
frozen `config` with a Zod schema in front, so a bad environment is a startup
crash rather than a null dereference mid-booking), and `console.warn('--CONFIG--',
config)` on boot (the object holds a database URL with credentials in it).

**Verification:** every restructure was done against a green suite, and typecheck,
lint, both suites, a `dist` boot and a container rebuild were re-run after each.
The alias rewrite in particular is not obvious from a passing test run — `npm test`
resolves aliases through Vitest, so only running the built `dist` proves
`tsc-alias` did its job.

---

## 2026-11-26 · M3 — the bug no test could have caught

**What happened:** the booking write path landed with 35 integration tests green
against a real PostgreSQL, plus 117 unit tests. Then the first real HTTP request
against the seeded database returned `400 dealershipId: Invalid UUID`.

**Cause:** the Zod schema used `z.uuid()`, which enforces the RFC-4122 version and
variant bits. Postgres' `uuid` type does not — it accepts any 8-4-4-4-12 hex
string — and the seed uses memorable ids like
`11111111-1111-1111-1111-111111111111` so demos and the video script stay stable.
The API was validating more strictly than the column, so every id that actually
existed in the database was rejected.

**Why the tests were blind to it:** every fixture builds its ids with
`gen_random_uuid()`, which returns proper v4. The tests and the code shared the
same wrong assumption, which is the failure mode automated tests cannot see on
their own. Only driving the deployed binary against the seeded data exposed it.

**Fix and guard:** `z.guid()`, with a comment saying why, and a regression test
asserting the schema accepts an id the database accepts. The entry is here because
the lesson generalises: a suite written alongside the code inherits its
assumptions, so something outside that loop — a real request, a real dataset —
has to close the circle.

---

## 2026-11-26 · M3 — the SAVEPOINT, caught in design rather than production

The trap recorded back in M1 arrived on schedule. Retrying the next candidate pair
after a `23P01` only works inside a `SAVEPOINT`; without one the retry dies with
`25P02 current transaction is aborted`, and the symptom is a booking that fails
while capacity is sitting free.

It was written into `AGENTS.md` before any of this code existed, so it was built
in rather than debugged. Two integration tests pin it: one where every candidate
pair was taken in between, which must give up cleanly, and one where the first
pair was taken and the second was not, which must book on the second **inside the
same transaction**. The second test is the one that would fail without the
savepoint.

**The general point:** the cheapest place to catch a class of bug is the place
where you write down that it exists. The first-party `@nestjs/idempotency` package
was evaluated the same way and rejected for a reason now in
[ADR 0004](adr/0004-idempotent-booking.md) — it cannot share the booking's
transaction, which is the entire mechanism.

---

## 2026-11-26 · M4 — a twenty-line probe beat a confident argument

Rescheduling raised one question before any code: does an exclusion constraint
reject an `UPDATE` that moves a row onto a range the **same row** already occupies?
Moving a 09:00 job to 09:30 is the most ordinary reschedule there is, and if that
is illegal the whole design changes.

I reasoned it out from Postgres' MVCC visibility rules — the old row version is
deleted by the *current* command, `cmax >= curcid` under `SnapshotDirty`, therefore
visible, therefore a conflict — and arrived at a two-statement workaround: flip the
status out of the constraint's partial-index predicate, then take the new slot in a
second statement, so the original index entry is deleted by an *earlier* command
and goes invisible.

The argument was coherent, specific, and wrong.

Rather than build on it I wrote a twenty-line probe against a real PostgreSQL:

| Probe | Result |
|---|---|
| `UPDATE` onto a range the row itself overlaps | **succeeds** |
| The same `UPDATE` when another row holds that range | `23P01`, as it must |

Postgres checks an exclusion constraint against *other* rows. A reschedule is a
plain `UPDATE`. The workaround would have shipped as dead code with a
plausible-sounding comment above it — which is worse than no comment, because the
next person reads it as a reason.

**The general point:** a model's reasoning about a database is a hypothesis, and
the database is sitting right there. The probe cost two minutes and replaced a
paragraph of confident prose with two rows of evidence. ADR 0005 records both the
result and the fact that it overturned the design.

---

## 2026-11-26 · M4 — random test data was hiding a deadlock

Two bugs fell out of one failing run, and neither was in the code I had just
written.

**The flake.** The least-loaded assignment strategy breaks ties on resource id, and
the test fixtures built ids with `gen_random_uuid()`. So which bay an equal-load
booking picked was a coin toss, and one test — which needed the EV bay left free —
had been passing about two runs in three since M3. Fixing it meant giving fixture
resources fixed, ordered ids, the way the seed already does.

**What that exposed.** With ordering deterministic, every concurrent request now
attempted candidate pairs in the *same* order, and the twelve-way concurrency test
started failing with `40P01` — deadlock detected. Random ids had been scattering the
contention and hiding it.

This was a real defect, not a test artefact. A deadlock aborts the **whole**
transaction, so the `SAVEPOINT` that absorbs a `23P01` cannot touch it; before this
the error escaped the service as a `500`, intermittently, under exactly the load
the system exists to handle. It reproduces in roughly one run in three.

The fix is to treat `40P01` as what it is — a lost race whose work was discarded,
so there is nothing to repair and it can simply be done again — and retry the whole
transaction, bounded, before answering `slot-unavailable`. `G4` in the constraints
suite now reproduces the deadlock deterministically, with two transactions reaching
for each other's resources, so the handling is pinned rather than hoped for.

**The general point:** non-determinism in test data is not harmless noise. It had
been buying false confidence in one test and simultaneously concealing a production
fault in another. Making the fixtures boring made both visible in the same run.

---

## 2026-11-26 · M4 — the scope of a refusal

A smaller judgement, recorded because it was a deliberate narrowing rather than an
oversight. A `409` now carries the three nearest bookable starts, so an advisor can
offer them while the customer is on the line. The obvious move is to attach them to
every conflict.

`vehicle-already-booked` is excluded. Availability is computed from technicians and
bays; it knows nothing about where that particular car already is, so any
alternative it suggested could fail for exactly the same reason — a suggestion that
is wrong about half the time is worse than no suggestion. The lookup also only runs
on the failure path, and if it throws, the original refusal is returned untouched:
a missing suggestion must never replace the reason.
