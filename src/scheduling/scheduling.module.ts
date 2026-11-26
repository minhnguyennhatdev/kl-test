import { Module } from '@nestjs/common';

/**
 * Appointment scheduling — the feature this service exists for.
 *
 * Inside the module the layers stay separate, and the dependencies point inwards:
 *
 *   domain/          pure rules. No Nest decorators, no I/O, no clock reads.
 *                    Imports only `common/errors` and `common/time`, which is
 *                    what keeps `npm test` free of Docker.
 *   application/     use cases. Own the transaction and the idempotency key.
 *                    No SQL, no HTTP.                                   [M3]
 *   infrastructure/  Kysely repositories and the outbox writer.         [M3]
 *   dto/             Zod schemas, the single source for validation,
 *                    TypeScript types and the OpenAPI document.         [M3]
 *   controllers.     HTTP only: parse, delegate, map errors.            [M3/M4]
 */
@Module({
  imports: [],
  controllers: [],
  providers: [],
  exports: [],
})
export class SchedulingModule {}
