# ADR 0002 — The booking invariant lives in the schema

**Status:** accepted, amended 2026-12-01 (the vehicle constraint was dropped; see below) · **Date:** 2026-11-26

## Context

Core requirement 2 of the scenario says: *"Before confirming, check for the
availability of both a ServiceBay and a qualified Technician for the entire
service duration."* Implemented literally — `SELECT` to check, `INSERT` to book —
two concurrent requests for the last slot both pass the check and both book it.
It is a textbook check-then-act (TOCTOU) race, and it is the default shape of
generated code for this requirement.

## Options considered

| Approach | Verdict |
|---|---|
| `SELECT` then `INSERT` | Broken under any concurrency. Passes every sequential test. |
| `SELECT … FOR UPDATE` on resource rows | Correct, but the invariant lives in a lock that every future code path has to remember to take. |
| `SERIALIZABLE` isolation | Correct, but pushes retry handling into every caller and costs throughput on unrelated work. |
| **GiST `EXCLUDE` constraints** | **Chosen.** |

## Decision

`appointment.slot` is a `tstzrange` with half-open `[start, end)` bounds, and the
table carries three partial exclusion constraints — one per resource that cannot
be in two places at once:

```sql
EXCLUDE USING gist (technician_id  WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (service_bay_id WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
EXCLUDE USING gist (vehicle_id     WITH =, slot WITH &&) WHERE (status <> 'CANCELLED')
```

`btree_gist` supplies the mixed `uuid WITH =` / `tstzrange WITH &&` operator class.

Three details are deliberate:

1. **Half-open bounds.** 09:00–10:00 and 10:00–11:00 are adjacent, not
   overlapping. With `[]` every consecutive booking in the workshop is rejected.
2. **`slot` is the *blocking* range** — service plus the dealership's turnaround
   buffer — while `service_starts_at`/`service_ends_at` is what the customer is
   told. Buffers are therefore enforced by the same mechanism as overlap, with no
   second code path.
3. **The predicate names `CANCELLED` only.** A `NO_SHOW` or `COMPLETED`
   appointment still consumed workshop time and keeps its slot.

The vehicle constraint is not in the brief. It is true in the domain — a car
cannot be on two ramps at once — and costs three lines.

## Consequences

- The invariant cannot be violated from any code path, replica, migration or
  background job. The application chooses *which* resources to try; it cannot
  produce an invalid state.
- Conflicts surface as SQLSTATE `23P01`, mapped to HTTP 409 with a reason code.
- **Retrying another candidate after a conflict requires a `SAVEPOINT`**: in
  Postgres a constraint violation aborts the entire transaction, so a naive retry
  fails with `25P02`.
- All bookings for one technician serialise on one GiST index entry. For a
  dealership — tens of bays, hundreds of bookings a day — this is correct and
  fast. The documented path beyond it is partitioning by `dealership_id`, since
  no cross-dealership booking exists in the domain.
- PostgreSQL is now a hard requirement, not an interchangeable store. MySQL has no
  exclusion constraints; a document store has no cross-document invariant. This is
  *the* reason for the database choice.

## Amendment — 2026-12-01: the vehicle constraint is dropped

`migrations/0008_drop_vehicle_overlap.sql` removes
`appointment_vehicle_no_overlap`. The brief constrains a booking by service bay
and technician; a vehicle is not a resource the booking holds, and one car may
have overlapping appointments. The technician and bay constraints, and
everything above about them, are unchanged. The `409 vehicle-already-booked`
response went with it.

## Evidence

`test/integration/appointment-constraints.int-spec.ts` proves it against a real
PostgreSQL, with no application code involved: overlaps rejected for technician,
bay and vehicle; adjacency accepted; cancellation releasing the slot; a no-show
keeping it; and twelve simultaneous bookings for one slot producing exactly one
row.
