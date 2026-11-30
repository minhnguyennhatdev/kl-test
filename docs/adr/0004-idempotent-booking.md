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

### Amendment, 2026-11-30 — the key is read before the pair is planned

As first built, the claim above was the *only* place a key was looked at, and it
sits inside the booking transaction — which the write path reaches only after it
has planned a technician and a bay. When the original booking took the last pair
for that slot, the retry was refused by the planner before the key was ever read,
and the client got `409 no-qualified-technician` instead of its own booking back.
A planner cannot tell a retry from a rival; only the key can.

So `book()` now reads the key first, and answers from it when it is `COMPLETED`.
The transactional claim is unchanged and still does the real work: an uncommitted
claim is invisible to the earlier read, so simultaneous retries still meet at the
unique index rather than at this lookup. The cost is one primary-key read per
booking.

This was found by [capturing the evidence](../scenarios.md) for the scenarios
this project claims to handle, not by a test — the suite's fixture for E4 had
spare capacity, so the replay path was always reachable in it.

## Consequences

- Retries are safe, which in turn makes client-side timeouts safe — including a
  retry of the booking that consumed the last technician and bay, which is the
  case most worth protecting and the one that was wrong until the amendment above.
- Keys accumulate and need a retention policy; out of scope here, noted as a
  scheduled cleanup.
- The claim and the booking share one transaction, so a rolled-back booking also
  releases its key.
