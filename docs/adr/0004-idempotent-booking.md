# ADR 0004 — Booking requires an Idempotency-Key

**Status:** accepted · **Date:** 2026-11-26 · **Implemented:** M3

## Context

A service advisor books over the phone. The button is double-clicked, or the
response times out and the client retries. Without protection the customer gets two
appointments and the workshop loses a slot it could have sold.

## Options considered

`@nestjs/idempotency` is the first-party package for exactly this, and it was the
first thing checked. It was not used, for two reasons:

1. **The key has to be claimed inside the booking transaction.** The package wraps
   the handler and keeps keys in its own store, so a key outlives a booking that
   rolled back, and two simultaneous retries race instead of one blocking on the
   other's uncommitted row. Sharing the transaction is the whole mechanism here.
2. The project does use TypeORM now, but the package's store would still run the
   claim outside the booking's `EntityManager`, so point 1 stands regardless of
   which client is underneath.

The hand-rolled version is one table and about forty lines, and it buys exact
transactional semantics.

## Decision

`POST /api/v1/appointments` requires an `Idempotency-Key` header. The key is
claimed with `INSERT … ON CONFLICT DO NOTHING` on `idempotency_key`:

- a row was inserted → this is the first arrival; proceed, then store the response;
- no row was inserted and the stored state is `COMPLETED` → replay the stored
  response, create nothing;
- no row was inserted and the state is still `IN_FLIGHT` → the original request has
  not finished; answer `409` rather than guessing.

A request fingerprint is stored alongside the key so that reusing a key with a
different payload is an error rather than a silent replay.

## Consequences

- Retries are safe, which in turn makes client-side timeouts safe.
- Keys accumulate and need a retention policy; out of scope here, noted as a
  scheduled cleanup.
- The claim and the booking share one transaction, so a rolled-back booking also
  releases its key.
