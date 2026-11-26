# ADR 0001 — Feature modules, with layers inside each module

**Status:** accepted · **Date:** 2026-11-26 · **Supersedes:** the layer-first draft

## Context

Two structures were on the table, and they are usually presented as rivals.

**Layer-first** — `src/domain`, `src/application`, `src/infrastructure`, `src/api`
at the root — makes the dependency rule obvious and keeps the pure core honest,
which matters because the brief asks for "a suite of tests that validate the core
business logic". Interval arithmetic, opening-hours fitting and skill matching have
to be testable without HTTP or a database.

**Feature-first** — a Nest module per feature, with its controller, providers and
types beside each other — is what the framework is built around. `nest g module
scheduling` creates `src/scheduling/`, modules are the unit of dependency injection
and lazy loading, and a reviewer who knows Nest can find anything immediately. A
layer-first tree fights the CLI and puts every change to one feature in four
distant folders.

## Decision

Both, because they answer different questions. **Feature modules at the root; layers
inside the module that has them.**

```
src/
├── common/          cross-cutting, knows about no feature: errors, logging, Clock
├── config/          environment validation (Zod), fails fast at boot
├── database/        Kysely instance, schema types, migrator, range helpers
├── health/          liveness and readiness
├── scheduling/      THE feature
│   ├── scheduling.module.ts
│   ├── domain/          pure rules — no Nest, no I/O, no clock reads
│   ├── application/     use cases; own transactions and idempotency      [M3]
│   ├── infrastructure/  Kysely repositories, outbox writer               [M3]
│   ├── dto/             Zod schemas: validation + types + OpenAPI        [M3]
│   └── *.controller.ts  HTTP only: parse, delegate, map errors        [M3/M4]
└── cli/             migrate and seed entrypoints, compiled into the image
```

The dependency rule survives the move, and is narrower than before:
`scheduling/domain` imports **only** `common/errors` and `common/time`. It contains
no Nest decorator, performs no I/O, and never reads the system clock — time arrives
through the injected `CLOCK` port.

`CommonModule` is `@Global` and provides `CLOCK`. `DatabaseModule` is `@Global` and
provides the Kysely instance and the pool. Feature modules import neither
explicitly, which keeps `scheduling.module.ts` about scheduling.

## Consequences

- `npm test` runs the whole domain in ~200ms with no Docker; `npm run test:int`
  carries everything that needs a real PostgreSQL. The split is possible only
  because the domain has no infrastructure imports.
- A reviewer sees `src/scheduling/` and knows where the feature lives; a Nest
  developer sees the module file and knows how it is wired.
- A second feature — invoicing, parts, courtesy vehicles — is a sibling folder,
  not a fifth entry in four separate layer folders.
- Nothing mechanically stops an import from `scheduling/domain` into
  `database/`. It is a review rule today, written into `AGENTS.md`; a lint boundary
  rule is worth adding if the project grows.
- Unit tests sit beside the code they test (`time-slot.spec.ts`), which is the Nest
  convention, while integration tests live under `test/` because they need
  Testcontainers and a different Vitest config.
