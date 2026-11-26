# ADR 0005 — Moving an appointment, and deadlocks as lost races

**Status:** accepted · **Date:** 2026-11-26 · **Implemented:** M4

## Context

Rescheduling looks like booking, but it has a problem booking does not: the
appointment being moved is itself holding a slot. Moving a 09:00 job to 09:30 on
the same technician means writing a range that overlaps a range the same row
already owns.

The obvious fear is that the exclusion constraint rejects the row against its own
previous version, which would make the most ordinary reschedule — nudge it half an
hour — impossible. A design was drafted around that fear: release the slot in one
statement by flipping the status out of the constraint's predicate, then take the
new one in a second statement.

**That design was never needed.** A twenty-line probe against a real PostgreSQL
settled it before any of it was written:

| Probe | Result |
|---|---|
| `UPDATE` moving a row onto a range **it itself** overlaps | **succeeds** |
| The same `UPDATE` when **another** row holds the target range | `23P01`, as it must |

Postgres checks an exclusion constraint against *other* rows. An appointment never
conflicts with the time it is vacating. The workaround would have been dead code
with a plausible-sounding comment above it — the worst kind.

## Decision

**A reschedule is a single `UPDATE`.** The appointment keeps its id, its audit
trail and its customer-facing reference; only the technician, bay and ranges
change. Resources are reassigned from scratch rather than kept, because the
original technician may be busy at the new time and clinging to them would turn a
movable appointment into a rejected one.

The appointment is excluded from its own candidate search (`excludeAppointmentId`).
The database already excludes it; without this the advisory read would be stricter
than the write and would refuse moves the write path would have accepted.

**A deadlock is a lost race, not a server fault.** Two bookings that each hold one
technician-and-bay pair and then reach for the other's will deadlock, and Postgres
kills one with `40P01`. That is not hypothetical: it fires in roughly one run in
three of the twelve-way concurrency test, and `G4` in
`tests/databases/postgres/appointment-constraints.int-spec.ts` reproduces it
deterministically.

`40P01` aborts the **whole** transaction, so a `SAVEPOINT` cannot absorb it the way
it absorbs a `23P01` — there is nothing left to roll back to. The victim's work is
simply gone, which also means there is nothing to repair: the transaction is
retried whole, up to three times, and only then answered as `slot-unavailable`.

## Consequences

- An appointment id is stable across moves, so anything holding one — a reminder
  SMS, a customer's booking reference, a DMS record — stays valid.
- Cancellation is idempotent on purpose: it asks for a *state*, not a transition,
  so a retried cancellation answers with the same appointment instead of `409`.
  Transition rules still reject cancelling a `COMPLETED` job.
- A deadlock no longer surfaces as a `500`. Before this milestone it would have,
  intermittently, under exactly the load the system exists to handle.
- The retry is bounded, so sustained contention answers rather than stalling.
