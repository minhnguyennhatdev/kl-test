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
