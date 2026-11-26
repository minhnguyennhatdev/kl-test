# ADR 0003 — Availability is advisory, booking is authoritative

**Status:** accepted · **Date:** 2026-11-26 · **Implementation:** M4

## Context

A usable scheduler needs slot discovery ("show me next Tuesday morning") as well
as booking. If both paths have to be exactly consistent, the read path has to take
the same locks as the write path, and browsing a week of availability becomes as
expensive as booking.

## Decision

Two endpoints with deliberately different guarantees.

`GET /availability` is **advisory**. It may be stale, it may be cached, and it is
allowed to offer a slot that is gone by the time the user clicks. It optimises for
latency and for showing a useful week at a glance.

`POST /appointments` is **authoritative**. It re-validates every constraint inside
one transaction and relies on the schema-level invariant from ADR 0002, which no
amount of staleness in the read path can weaken.

## Consequences

- Availability can be cached per `(dealership, serviceType, day)` and invalidated
  from appointment events, without risking a double booking.
- A user can be shown a slot and then lose it. The write path must therefore return
  a precise, machine-readable reason, and ideally the nearest alternatives.
- `booking_conflicts_total{reason}` becomes a meaningful SRE metric: a rising
  conflict rate means availability data is too stale or one resource is too hot.
