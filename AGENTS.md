# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent all`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

`NodeAdapter` from `@nestjs/platform-node` is the fastest HTTP adapter, ahead of Fastify (https://docs.nestjs.com/http/performance.md).

A route handler can return a web `Response`, a `ReadableStream` or an async generator, and Nest streams it as it's produced (https://docs.nestjs.com/http/streaming-responses.md).

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

In this project, `src/main.ts` creates the app and listens on `PORT` (3000 by default) and `src/app.module.ts` is the root module. Tests live under `tests/`, mirroring `src/` path for path: `*.spec.ts` is pure and runs without Docker (`npm test`), `*.int-spec.ts` runs against a real PostgreSQL through Testcontainers (`npm run test:int`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.

## This project

The Unified Service Scheduler: resource-constrained appointment booking for a
dealership service department. See `docs/` for the build plan, assumptions and ADRs.

`@nestjs/observe` was removed from the generated scaffold. Observability here is
self-hosted and vendor-neutral — Pino to stdout with a correlation id on every
line, and Prometheus metrics at `/metrics` — because the assessment asks for an
observability *strategy* a reviewer can run locally without signing up for a
service. OpenTelemetry was planned and deliberately cut; see ADR 0006.

### Rules that are not negotiable

- **The booking invariants live in the schema, not in application code.** Two
  GiST `EXCLUDE` constraints in `migrations/0004_appointments.sql` make a
  double-booked technician or bay unrepresentable. Never "fix" a 23P01 by
  removing a constraint, and never add a write path that bypasses them. (0004
  also created a vehicle constraint; `0008` dropped it as a product decision —
  a vehicle is not a held resource, so one car may have overlapping jobs.)
- **Ranges are half-open `[start, end)`.** Back-to-back bookings must not collide.
- **Nothing reads the system clock directly.** Inject `ClockService`
  (`@commons/modules/clock/clock.service.js`); tests use `FixedClock` from
  `tests/support/fixed-clock.ts`.
- **Every `domain/` folder stays pure** (`src/modules/appointment/domain`,
  `src/modules/availability/domain`, and `src/commons/time`): no Nest decorators,
  no I/O, no clock reads. They import from `@commons/exceptions`, `@commons/time`
  and another feature's `domain/` only. They are tested without Docker in
  milliseconds, and that is only possible while they stay pure.
- **`appointment` depends on `availability`, never the reverse.** The appointment
  module reaches dealerships, service types and alternatives through the exported
  `AvailabilityService`; nothing in `availability` imports from `appointment`.
- **Retrying a candidate resource after a 23P01 needs a `SAVEPOINT`.** A constraint
  violation aborts the whole transaction in Postgres; without a savepoint the retry
  fails with 25P02.
- Store instants in UTC; opening hours are dealership-local wall-clock times resolved
  through the dealership's IANA zone with Luxon.

### Structure

The layout follows the house kit, `minhnguyennhatdev/NESTJS-KIT`: `commons/`,
`configs/`, `databases/<engine>/`, `modules/<feature>/`. See
[ADR 0001](docs/adr/0001-layering.md). Follow it rather than inventing a variant:

- A new feature is `src/modules/<feature>/` with its own `<feature>.module.ts`,
  registered in the `FeatureModules` array in `app.module.ts`.
- A service is a plain `@Injectable()` class in `<name>.service.ts` (a repository
  in `<name>.repository.ts`), listed directly in the module's `providers` and
  injected by its class — no interface, no `Symbol` token, no `implements/`
  folder. Shared command and result shapes live in `<feature>.types.ts`. Test
  doubles live in `tests/support/`, not in `src/`.
- Route paths live in `configs/route.config.ts` as `ROUTER`. A controller never
  carries a path literal.
- Anything global (pipes, interceptors, prefix) goes in `configs/app.config.ts`,
  not in `main.ts`.
- Imports use `@app`, `@commons/*`, `@configs/*`, `@databases/*`, `@modules/*`,
  and carry the `.js` extension because this project is ESM. `tsc-alias` rewrites
  them at build time, which is why `build` is two steps.

### Tests

`npm test` is unit + property only and needs no Docker. `npm run test:int` starts a
real PostgreSQL through Testcontainers — the invariant under test *is* a Postgres
feature, so a mock would assert nothing. Integration specs are named `*.int-spec.ts`.
