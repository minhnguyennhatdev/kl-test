# ADR 0006 — The contract is generated, and tracing was cut

**Status:** accepted · **Date:** 2026-11-26 · **Implemented:** M5

## Context

Two M5 decisions that both come down to the same question: what does a reviewer
running this locally actually get for the weight it costs?

### The contract

A hand-written OpenAPI document is wrong within a week. `@nestjs/swagger` is the
first-party answer and was checked first — it builds the document from
`@ApiProperty()` decorators on DTO classes. This project has no DTO classes:
validation is Zod, through Nest's `StandardSchemaValidationPipe` and
`@Body({ schema })`. Adopting it would mean maintaining a second, decorator-shaped
description of every payload beside the real one, which is precisely the drift the
document is meant to prevent.

### Tracing

The build plan named OpenTelemetry as the first cut line. It would mean the SDK,
auto-instrumentation for HTTP and `pg`, an exporter and a collector to look at
anything — and the thing it buys a reviewer, *tie this failing request to what the
database did*, is largely what a correlation id already gives at a tenth of the
weight.

## Decision

**The document is generated from the schemas that already validate requests**, and
response types are `z.infer` of the schemas the document publishes. A mismatch
between the API and its description is therefore a *compile* error, not a
documentation bug. `src/cli/openapi.ts` writes `docs/api/openapi.json`, and a test
compares the committed file with what the code generates — change a schema without
regenerating and the suite fails. (JSON rather than YAML: identically valid
OpenAPI 3.1, and one fewer dependency for a cosmetic difference.)

**Tracing is not built.** Instead: a correlation id accepted from the caller or
generated, carried through `AsyncLocalStorage` so every log line has it without
any call site passing one, echoed in `x-correlation-id`, and repeated in every
problem+json body. The seam for OTel is one interceptor.

## Consequences

- The published contract cannot drift from the code without a red test. Verified
  by mutation: adding a field to a request schema fails the suite until the
  document is regenerated.
- The `Problem` schema is a **loose** object on purpose. RFC 9457 allows extension
  members and this API uses them — `alternatives`, `qualifiedTechnicians`,
  `requiredSkills` — so emitting `additionalProperties: false` would publish a
  contract the service does not keep.
- No distributed trace across services. For a single service with one database,
  the correlation id plus `availability_search_duration_seconds` and the RED
  histogram answer the same questions. For a second service, this is the first
  thing to add back.
- `/openapi.json` and `/harness` are served by the API itself, so the demo is
  same-origin: no CORS to enable and no second server to run.
