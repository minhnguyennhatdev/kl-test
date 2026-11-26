import { Module } from '@nestjs/common';

/**
 * Appointment scheduling — the feature this service exists for.
 *
 *   domain/          pure rules. No Nest decorators, no I/O, no clock reads.
 *                    Imports only `@commons`, which is what keeps `npm test`
 *                    free of Docker.
 *   scheduling.interface.ts   service contracts and their injection tokens  [M3]
 *   scheduling.service.ts     Providers binding each token to an implement   [M3]
 *   implements/               the concrete services                         [M3]
 *   dtos/                     Zod schemas: validation + types + OpenAPI      [M3]
 *   scheduling.controller.ts  HTTP only: parse, delegate, map errors      [M3/M4]
 */
@Module({
  imports: [],
  controllers: [],
  providers: [],
  exports: [],
})
export class SchedulingModule {}
