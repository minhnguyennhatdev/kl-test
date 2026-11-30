# ADR 0001 — Project structure follows the house NestJS kit

**Status:** accepted · **Date:** 2026-11-26
**Supersedes:** the layer-first draft, and the plain feature-module draft

## Context

Three structures were considered, in this order.

**Layer-first** — `domain/`, `application/`, `infrastructure/`, `api/` at the root
of `src`. Makes the dependency rule obvious, and fights the framework: `nest g`
creates feature folders, and every change to one feature lands in four distant
directories.

**Plain Nest feature modules** — a folder per feature with layers inside. Better,
and still a structure invented for this repository alone.

**The house kit** — [`minhnguyennhatdev/NESTJS-KIT`](https://github.com/minhnguyennhatdev/NESTJS-KIT).
A structure the team already runs in production, which someone reviewing this
submission would recognise immediately.

The deciding argument is that a convention someone already uses beats a defensible
structure they have to learn. Nothing in the kit conflicts with the one property
this codebase cannot give up — a pure, framework-free domain — so there is no
trade to make.

## Decision

Adopt the kit's layout and naming.

```
src/
├── app.module.ts                 RootModules + FeatureModules
├── main.ts                       bootstrap → useLogger → appConfig → listen
├── commons/                      cross-cutting; knows about no feature
│   ├── constants/                index.ts, exception.ts (the error-code catalogue)
│   ├── exceptions/               DomainError
│   └── modules/
│       ├── clock/                clock.module.ts · clock.service.ts
│       └── logger/               logger.module.ts · system-logger.ts
├── configs/
│   ├── configuration.ts          frozen `config`, validated at import
│   ├── root.config.ts            RootModules
│   ├── app.config.ts             global prefix, shutdown hooks
│   └── route.config.ts           ROUTER — every path in one place
├── databases/
│   └── postgres/                 postgres.module.ts · postgres.providers.ts
│                                 schema.ts · migrator.ts · range.ts
├── modules/
│   ├── health/                   health.module · health.controller · indicators/
│   ├── availability/             availability.module.ts · domain/ (pure)
│   └── appointment/              appointment.module.ts · domain/ (pure)
└── cli/                          migrate and seed entrypoints
```

Adopted along with the folders:

- **Path aliases** `@app`, `@commons/*`, `@configs/*`, `@databases/*`, `@modules/*`.
- **`RootModules` / `FeatureModules`** arrays, so `app.module.ts` reads as a
  manifest rather than an import pile.
- **`appConfig(app)`** for everything global, called from `main.ts`.
- **`ROUTER`** in `route.config.ts`: no route string literal in a controller.
- **`SystemLogger`** as the application logger, wired with
  `app.useLogger(app.get(SystemLogger))`.

## Where this deviates, and why

| Kit | Here | Reason |
|---|---|---|
| Mongo, Redis, Elasticsearch under `databases/` | `databases/postgres/` | The booking invariant is a PostgreSQL exclusion constraint (ADR 0002). The *shape* — one folder per engine, `*.module.ts` + `*.providers.ts` — is unchanged. |
| CommonJS, `tsconfig-paths` at runtime | ESM, aliases rewritten at build by `tsc-alias` | Nest 12 packages are ESM-only. Relative imports carry `.js`; `tsc-alias` turns the aliases into relative paths in `dist`, and `tsx` and Vitest resolve them from `tsconfig`. |
| `baseUrl: "./"` | `paths` relative to the tsconfig, no `baseUrl` | TypeScript 6 deprecates `baseUrl`. Same behaviour, no deprecated option. |
| `process.env.X \|\| 'default'` | the same frozen `config`, with a Zod schema in front | A bad environment becomes a startup crash with a precise message instead of a null dereference during the first booking. |
| `console.warn('--CONFIG--', config)` on boot | removed | The object holds a database URL with credentials in it. |
| Jest, `rootDir: src` | Vitest | What the Nest 12 scaffold ships. Unit specs still sit beside the code, as in the kit. |
| no `test/` directory | `test/` for the Testcontainers suites | They need a real PostgreSQL and a separate Vitest config, and must stay out of the fast default `npm test`. |
| no domain layer | `modules/<feature>/domain/`, plus `commons/time/` | The kit has no feature with rules worth isolating; this one does. Each folder sits beside its feature's services and repositories, so it extends the convention rather than contradicting it. Time primitives both features need live in `commons/time/`. |
| one module per feature | `availability` and `appointment` as two modules, one-way | Booking was first one `scheduling` module holding both halves of ADR 0003. Split so the advisory read side and the authoritative write side are separate modules. `AppointmentModule` imports `AvailabilityModule` and uses its exported `AvailabilityService`; dealership and service-type loading moved to the availability side so the dependency only runs one way. |
| Interface + `Symbol` token + `implements/` for every provider | plain `@Injectable()` classes, injected by class | Every token had exactly one production implementation, so the interface, the token, the `Provider` object and the `implements/` file were four places to change for one class. Test doubles subclass or stand in for the class from `tests/support/`. Adopted at first, removed once the indirection had shown it bought nothing. |

## Consequences

- A reviewer who knows the kit can navigate this repository without being told how.
- The dependency rule survives and is narrower than before:
  each `domain/` folder imports from `@commons` (and another feature's `domain/`) and nothing else. No Nest
  decorator, no I/O, no `Date.now()` — time arrives through the injected `ClockService`.
  That is what keeps `npm test` free of Docker, at ~200ms for 102 tests.
- Aliases mean the build is now two steps (`nest build && tsc-alias`). Forgetting
  the second one produces a `dist` that cannot resolve `@commons/...` at runtime,
  so it belongs in the `build` script and not in anyone's memory.
- Nothing mechanically prevents an import from `domain/` into `@databases`. It is
  a review rule, written into `AGENTS.md`; a lint boundary rule is worth adding if
  the project grows.
