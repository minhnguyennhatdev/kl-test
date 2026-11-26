import { ConfigModule } from '@nestjs/config';
import { ClockModule } from '@commons/modules/clock/clock.module.js';
import { LoggerModule } from '@commons/modules/logger/logger.module.js';
import { MetricsModule } from '@commons/modules/metrics/metrics.module.js';
import { OpenApiModule } from '@commons/modules/openapi/openapi.module.js';
import { PostgresModule } from '@databases/postgres/postgres.module.js';

/**
 * Infrastructure and cross-cutting modules every feature may rely on. Feature
 * modules import none of these explicitly — they are global — which keeps a
 * feature module about its feature.
 */
export const RootModules = [
  ConfigModule.forRoot({ isGlobal: true }),

  // databases
  PostgresModule,

  // common modules
  LoggerModule,
  MetricsModule,
  OpenApiModule,
  ClockModule,
];
