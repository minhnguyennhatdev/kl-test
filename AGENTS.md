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

In this project, `src/main.ts` creates the app and listens on `PORT` (3000 by default), `src/app.module.ts` is the root module that imports the others, and `AppController` and `AppService` are samples. Unit tests sit beside the code as `*.spec.ts` and the e2e test is in `test/`; Vitest runs them (`npm test`, `npm run test:e2e`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.

## This project

The Unified Service Scheduler: resource-constrained appointment booking for a
dealership service department. See `docs/` for the build plan, assumptions and ADRs.

`@nestjs/observe` was removed from the generated scaffold. Observability here is
self-hosted and vendor-neutral — Pino to stdout, Prometheus metrics, OpenTelemetry
traces — because the assessment asks for an observability *strategy* that a reviewer
can run locally without signing up for a service.

### Rules that are not negotiable

- **The booking invariants live in the schema, not in application code.** Three
  GiST `EXCLUDE` constraints in `migrations/0004_appointments.sql` make a
  double-booked technician, bay or vehicle unrepresentable. Never "fix" a 23P01 by
  removing a constraint, and never add a write path that bypasses them.
- **Ranges are half-open `[start, end)`.** Back-to-back bookings must not collide.
- **Nothing reads the system clock directly.** Inject `CLOCK` (`src/common/time/clock.ts`).
- **`src/scheduling/domain` stays pure**: no Nest decorators, no I/O, no clock
  reads, and imports from `common/errors` and `common/time` only. It is tested
  without Docker in milliseconds, and that is only possible while it stays pure.
- **Retrying a candidate resource after a 23P01 needs a `SAVEPOINT`.** A constraint
  violation aborts the whole transaction in Postgres; without a savepoint the retry
  fails with 25P02.
- Store instants in UTC; opening hours are dealership-local wall-clock times resolved
  through the dealership's IANA zone with Luxon.

### Structure

Feature modules at the root (`scheduling/`, `health/`), with layers inside the
module that has them; `common/`, `config/` and `database/` hold the cross-cutting
pieces. See [ADR 0001](docs/adr/0001-layering.md). Put a new feature in its own
folder with its own `*.module.ts` rather than extending `scheduling/`.

### Tests

`npm test` is unit + property only and needs no Docker. `npm run test:int` starts a
real PostgreSQL through Testcontainers — the invariant under test *is* a Postgres
feature, so a mock would assert nothing. Integration specs are named `*.int-spec.ts`.
