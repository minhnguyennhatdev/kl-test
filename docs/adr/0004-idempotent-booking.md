# ADR 0004 — Booking requires an Idempotency-Key

**Status:** accepted · **Date:** 2026-11-26 · **Implementation:** M3

## Context

A service advisor books over the phone. The button is double-clicked, or the
response times out and the client retries. Without protection the customer gets two
appointments and the workshop loses a slot it could have sold.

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
