# ADR 0001 — Hexagonal-lite layering inside a NestJS application

**Status:** accepted · **Date:** 2026-11-26

## Context

The brief asks for "a suite of tests that validate the core business logic". The
business logic here is interval arithmetic, opening-hours fitting, skill matching
and status transitions. If those rules are written inside controllers or
repositories, testing them requires HTTP or a database, which makes them slow,
awkward to exhaust, and entangled with framework upgrades.

## Decision

Four layers, with dependencies pointing inwards only:

| Layer | Contains | May import |
|---|---|---|
| `src/domain` | Pure functions and value objects. No Nest decorators, no I/O, no clock. | nothing in this project |
| `src/application` | Use cases. Owns transactions and idempotency. No SQL, no HTTP. | `domain`, port interfaces |
| `src/infrastructure` | Kysely repositories, the system clock, the outbox writer. | `domain`, `application` ports |
| `src/api` | Controllers, Zod schemas, problem+json mapping. | `application` |

Nest's DI container wires the ports. `CLOCK` is a token, not an import, so every
time-dependent rule is deterministic in a test.

## Consequences

- Domain tests run in milliseconds with no Docker, which is why `npm test` and
  `npm run test:int` are separate commands.
- One extra indirection between a controller and a repository. Accepted: the
  alternative puts untestable branching inside request handlers.
- Nothing stops a careless import from `domain` into `infrastructure` except
  review. A lint rule enforcing the boundary is worth adding if the project grows.
