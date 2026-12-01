# How AI was used to build this

This service was built with an AI assistant at every stage, from reading the brief
to writing these documents. This page follows that work in the order it happened:

| # | Phase | What the AI produced | Where it lives |
|---|---|---|---|
| 1 | [User stories](#1-user-stories) | The brief turned into stories with acceptance criteria | [`user-stories.md`](user-stories.md) |
| 2 | [System design](#2-system-design) | The hard problem named, the invariant placed in the schema, the modules drawn | [`system-design.md`](system-design.md), [ADRs](adr/) |
| 3 | [Scenarios](#3-scenarios) | 36 concrete scenarios and 18 ambiguities | [`scenarios.md`](scenarios.md), [`system-design.md` §7](system-design.md#7-ambiguities-and-assumptions) |
| 4 | [Plan](#4-plan) | Milestones, a test matrix, and what to cut if time ran out | [`build-plan.md`](build-plan.md) |
| 5 | [Executing the plan](#5-executing-the-plan) | The code, milestone by milestone, and later refactors | `src/`, `git log` |
| 6 | [Testing](#6-testing) | Unit, property, integration and race tests | `tests/`, `scripts/race.ts` |
| 7 | [Writing the docs](#7-writing-the-docs) | The README, design, scenarios, stories and this page | `docs/`, `README.md` |

Each phase says what the AI was asked to do, what came back, what I changed or
rejected, and how the result was checked by something other than the AI.

**The rule throughout:** AI output is a hypothesis until something outside the AI
confirms it. For code, that means no business rule is accepted until a test exists
that fails when the rule is removed. For claims about a database, it means asking
the database. For documentation, it means running what the page says.

---

## 1. User stories

**Asked:** read the Keyloop brief and turn Scenario A into user stories a reviewer
can check the build against.

**Produced:** [`user-stories.md`](user-stories.md). Stories US-1 to US-9 cover the
brief's three core requirements (R1 booking, R2 the availability check, R3 the
confirmed record). US-10 to US-16 go beyond the brief, and US-17 and US-18 are
for the future. Each story has acceptance criteria tied to scenario ids, and a
traceability table maps every requirement to its stories, tests and status.

**Changed:** the first draft was written from the code, so it described what had
been built rather than what was asked for. I had it reviewed against the brief
itself, which reordered the document around R1–R3 and marked honestly what was
partial (US-12: no route sets `IN_PROGRESS` or `COMPLETED`) and what wasn't built
(US-16). The scenarios were also cut down to one plain-language line each ("the
user books a slot that is already taken and gets a 409 with other times"), and
drawn as a user-flow diagram, now at the top of
[`system-design.md` §3](system-design.md#3-data-flow).

**Checked:** every "Done" in the traceability table names a test that exists and
passes. A story's status changed only when its test did: US-9 moved from Partial
to Done the day the idempotency gap described in [§7](#7-writing-the-docs) was
fixed.

---

## 2. System design

**Asked:** before any code, act as a design adversary. What is genuinely hard in
this scenario, and where would a straightforward implementation break?

**Produced:**

- **The hard problem.** Requirement 2 says to check that a bay and a qualified
  technician are free before confirming. Built literally, that is a `SELECT` then
  an `INSERT`, and two simultaneous requests can both pass the check. The AI
  weighed `SELECT … FOR UPDATE`, `SERIALIZABLE`, and exclusion constraints.
- **The decision.** Put the invariant in the schema: three GiST `EXCLUDE`
  constraints on a half-open `tstzrange`, one each for technician, bay and
  vehicle ([ADR 0002](adr/0002-exclusion-constraints.md)). The application picks
  good candidates; the database refuses bad ones.
- **The split.** Reads are advisory, writes are authoritative
  ([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)). That later became the module
  boundary: `availability` answers "when could this happen?", `appointment` books.
- **The traps, written down before they were hit.** Retrying the next candidate
  after a `23P01` needs a `SAVEPOINT`; ranges must be half-open or back-to-back
  bookings collide; durations must be computed in absolute time across daylight
  saving. These went into `AGENTS.md` as rules before the code existed.
- **Package evaluations.** `@nestjs/idempotency` was rejected because it can't
  share the booking's transaction, which is the whole mechanism
  ([ADR 0004](adr/0004-idempotent-booking.md)).

**Rejected:** `nest new` had wired `@nestjs/observe` into the app, pointing at a
hosted telemetry service, with agent guidance to prompt for an account. The brief
asks for an observability *strategy* a reviewer can run locally, so it was
removed in favour of Pino and Prometheus, which run locally. OpenTelemetry was planned too, and later cut on purpose ([ADR 0006](adr/0006-generated-contract-and-cut-tracing.md)).
Generated defaults are AI output too, and they carry decisions nobody made on
purpose.

**Checked:** the invariant was proved before any application code used it.
`tests/databases/postgres/appointment-constraints.int-spec.ts` runs against a real
PostgreSQL with no application code at all: twelve simultaneous inserts for one
slot give exactly one row and eleven `23P01`s.

The design document itself went through several rounds. The first versions
described the whole platform; it was narrowed to this repository, rebuilt around
the sections the brief asks for, and its component section cut down to the two
modules that hold business logic, with the core tables and what each column is for.

---

## 3. Scenarios

**Asked:** break each requirement into concrete situations, including the ones the
brief doesn't mention, and list every place the brief is ambiguous.

**Produced:** 36 scenarios across happy paths (A), conflicts (B), calendar edges
(C), lifecycle (D), validation (E), operations (F) and failure modes (G), and 18
ambiguities, each with a recommended default.

**Changed:** I chose the default for each ambiguity; they are now the assumption
register in [`system-design.md` §7](system-design.md#7-ambiguities-and-assumptions).
Two went beyond the brief because they are true in the domain: a vehicle can't be
booked twice at the same time anywhere (a third exclusion constraint, later
dropped in `0008` when I decided a vehicle is not a held resource), and a
no-show keeps its slot (only `CANCELLED` frees one).

**Checked:** each scenario became a row in the test matrix, and
[`scenarios.md`](scenarios.md) maps every one to the test that proves it, with
captured HTTP output from a running stack for the headline ones. Writing that page
is how the one scenario that didn't hold was found
([§7](#7-writing-the-docs)).

---

## 4. Plan

**Asked:** turn the design and scenarios into an order of work, with a fallback if
time ran short.

**Produced:** [`build-plan.md`](build-plan.md): milestones M0 to M5, a test matrix
naming the test for each scenario, and cut lines saying what to drop first.

**Changed:** the analysis moved the schema invariant to M1, ahead of all
application code. If the race is the only genuinely hard problem, it should be
solved first, and solved where no later code can undo it.

| Milestone | What it delivered |
|---|---|
| M0 + M1 | Project rails, then the three exclusion constraints, proved on their own |
| M2 | The pure domain layer: time slots, opening hours, booking policy, the status machine |
| M3 | The booking write path: idempotency, the savepoint loop, alternatives on a 409 |
| M4 | Availability, reschedule and cancel, and deadlocks treated as lost races |
| M5 | Logs, metrics, the generated OpenAPI contract, and the race script |

**Checked:** each milestone landed as its own commit with the suite green, and the
`git log` for 26 November follows the plan in order.

---

## 5. Executing the plan

**Asked:** write each milestone's code against the plan and the rules in
`AGENTS.md`.

**What I steered:**

- **Structure, three times.** The first layout had `domain/`, `application/`,
  `infrastructure/` at the top of `src`. It fought the framework, so it moved to
  feature modules, then onto the team's house NestJS kit, because a structure the
  reviewer already reads fluently is worth more than one I can defend
  ([ADR 0001](adr/0001-layering.md)). Later, `scheduling` was split into
  `availability` and `appointment` along the ADR 0003 line, and `BookingService`
  was renamed `AppointmentService` once it was the module's only service. Through
  all of it, each `domain/` folder stayed pure.
- **The data layer, twice.** Kysely first, then TypeORM, the first-party Nest
  integration. The first TypeORM version still kept range queries as raw SQL;
  they were later moved onto the query builder, with only `SET LOCAL
  lock_timeout` left raw.
- **What not to copy.** Three habits from the house kit were left out on purpose
  and written down: `baseUrl` (deprecated), `process.env.X || 'default'`
  (replaced by a Zod-validated config that crashes at startup), and logging the
  config on boot (it contains database credentials).

**Checked:** every restructure was done against a green suite, then typecheck,
lint, both test suites, a boot of the built `dist`, and a container build were
re-run. Running `dist` matters: Vitest resolves path aliases itself, so only the
built output proves `tsc-alias` did its job. For the move off raw SQL, the SQL
TypeORM generates for every method was printed and compared, clause by clause,
with the old queries before CI ran it against Postgres.

---

## 6. Testing

**Asked:** write the tests for each milestone: unit and property tests for the
pure domain, integration tests against a real PostgreSQL through Testcontainers.

A test suite written alongside the code it checks tends to share that code's
mistakes. So the tests were treated as AI output too, and checked the same way.
These are the cases where that mattered.

### M2: proving the tests can fail

The domain layer landed with 102 passing tests on the first run, which is exactly
when a suite deserves least trust. I changed `TimeSlot.overlaps()` from `<` to
`<=`, the classic half-open mistake, which rejects every back-to-back booking. Three
tests went red, including the property test that adjacent slots never overlap.
Reverted. The same was done later for the OpenAPI drift test: add a field to a
schema, watch it fail, revert.

### A test that proved nothing

The two-transaction contention test gave the second transaction a different
technician, bay *and* vehicle, then expected a rejection. Nothing was in
contention, so the insert legitimately succeeded. The schema was right and the
test was wrong; it now shares only the technician, so that invariant is the one
thing exercised.

### M3: the bug no test could have caught

117 unit and 35 integration tests were green. The first real HTTP request against
the seeded database returned `400 dealershipId: Invalid UUID`. The schema used
`z.uuid()`, which demands RFC 4122 version bits; Postgres doesn't, and the seed
uses readable ids like `11111111-…`. Every fixture used `gen_random_uuid()`, so the
tests and the code shared the same wrong assumption. Fixed with `z.guid()` and a
regression test. Only a real request against real data closed the loop.

### M4: a twenty-line probe beat a confident argument

Does an exclusion constraint reject an `UPDATE` that moves a row onto a range the
same row already holds? The AI reasoned through Postgres' MVCC visibility rules,
concluded yes, and designed a two-statement workaround. The argument was coherent,
specific, and wrong. A twenty-line probe against a real PostgreSQL showed the
`UPDATE` succeeds, and fails with `23P01` only when *another* row holds the range.
The workaround was never written ([ADR 0005](adr/0005-moving-an-appointment.md)).
A model's reasoning about a database is a hypothesis, and the database is right
there.

### M4: random test data was hiding a deadlock

Ties in assignment broke on resource id, and fixtures used random ids, so one test
passed about two runs in three. Fixing the ids made every concurrent request try
pairs in the same order, and the twelve-way test started failing with `40P01`:
deadlock. Random data had been hiding a real fault that surfaced as an
intermittent 500. Deadlocks are now retried as lost races, and test G4 reproduces
one deterministically.

### M5: the race script found three bugs

`scripts/race.ts` fires N simultaneous bookings at one slot over HTTP. One
assertion, that winners must equal the capacity availability advertised, found
three defects in a system with 226 passing tests:

1. **Candidate pairs were enumerated row by row**, so a cap of eight only ever
   reached two technicians. Walking the grid diagonally uses every technician and
   bay once in the first `min(T, B)` attempts.
2. **Inserts were queuing on contended rows** until the statement timeout, giving
   500s. My first fix made it worse; reading the actual log line (`57014`) showed
   why. A short `lock_timeout` turns the wait into "try the next pair", and a
   twelve-way race went from 8–10 seconds to under 2, with more bookings
   succeeding.
3. **A booking that gave up kept its idempotency key**, because the transaction
   committed. A client's own retry would have been refused for ever. The
   assertion was written first and watched failing, then fixed.

### Later: CI caught a test counting the wrong thing

After the TypeORM move, the availability cost test failed in CI: 12 queries against
a limit of 9. TypeORM's connection setup queries were being counted as part of the
search. The rule it protects held; the counter now starts after connecting.

**What runs where:** `npm test` runs 160 unit and property tests in under a
second, without Docker. `npm run test:int` runs the integration and concurrency
suite against a real PostgreSQL. CI runs both on every push, and the Docker image
is only built if they pass.

---

## 7. Writing the docs

**Asked:** write the README, system design, ADRs, scenarios, user stories, video
script and this page, and keep them in line with the code as it changed.

**The rule for docs:** a claim is only written down once it has been run. That
rule found the most important bug of the whole build.

### Writing the evidence down broke a scenario

[`scenarios.md`](scenarios.md) maps each scenario to its test and captures the
headline ones over HTTP. Transcribing E4, "a duplicate submit replays and creates
nothing", meant running it against the live stack twice. On `INTERIM_SERVICE` it
replayed: `201`, then `200` carrying the same appointment id. On
`EV_BATTERY_HEALTH`, which has one qualified technician and one capable bay, the
same two requests gave `201`, then `409 no-qualified-technician` — the answer
meant for a rival.

`book()` planned a technician and a bay before anything read the idempotency key,
because the key is claimed *inside* the booking transaction and that transaction
needs a pair to insert. When the original booking took the last pair, the planner
refused the retry before the key was ever looked at, and a planner cannot tell a
retry from a rival. The E4 test passed throughout and met this project's own gate.
It simply used a fixture with spare capacity, and
[ADR 0004](adr/0004-idempotent-booking.md), written in the same sitting, shared
that blind spot: the axis the bug lived on was resource pressure, and nothing
varied it.

Two regression tests were written first and watched failing. The fix reads a
completed key before planning and answers from it. The transactional claim is
deliberately untouched, because it is still what makes two *simultaneous* retries
safe — an uncommitted claim is invisible to the earlier read, so duplicates meet
at the unique index exactly as they did. The check that matters most sits beside
the others in the transcript: a rival arriving with a *fresh* key is still refused
as it always was. That is what says the fix recognises retries rather than
swallowing conflicts.

### Smaller corrections, all from checking rather than trusting

- **The harness showed the wrong time.** An 08:00 Reading slot rendered as 15:00,
  because the browser formatted it in its own zone. The API was right, so no test
  could see it; opening the page did.
- **A demo that could not be performed.** The video script's 409 beat had one
  client book a slot and then lose the race to itself, on the premise that a
  booked slot vanishes from the list it is reading. It does not — the grid lists a
  full slot at capacity 0 — so the beat became a two-client race, with a `curl`
  taking the slot behind the harness's back. Found by running the script's own
  steps against a live stack instead of reading them.
- **Example values were checked against the seed.** A drafted column description
  used `OIL_CHANGE` as an example service code. The seed has no such code, so it
  became `FULL_SERVICE`.
- **Line links were re-derived, not shifted.** When files moved, every link into
  the code was recomputed from the same line of code at its new path, rather than
  by adding an offset.
- **A question is not an edit request.** Asked "do I understand these three
  assumptions correctly?", the AI rewrote the three rows to match instead of
  answering. The rewrite blurred two distinct assumptions together; it was undone
  before it was pushed, and the question answered.
- **Docs follow the code.** Each refactor that changed a name, a path or a
  behaviour updated the README, the design document and the video script in the
  same commit, and the system design was reviewed against the brief section by
  section.

---

## What I would keep doing

- **Ask the AI to attack the design before it writes code.** The race, the
  savepoint and the idempotency ordering were all found by asking what breaks.
- **Treat tests as output, not as proof.** Break the rule on purpose and watch the
  test fail; vary the fixtures, especially resource pressure.
- **Run claims instead of reading them.** A probe, a real request, a live
  transcript: each found something a green suite could not.
