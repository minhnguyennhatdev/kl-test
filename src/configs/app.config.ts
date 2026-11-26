import { type INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { DomainExceptionFilter } from '@commons/filters/domain-exception.filter.js';
import { correlationMiddleware } from '@commons/modules/correlation/correlation.middleware.js';
import { config } from '@configs/configuration.js';
import { UNPREFIXED_ROUTES } from '@configs/route.config.js';

const appConfig = async (app: INestApplication): Promise<void> => {
  // Before everything else: health probes and metrics scrapes get a correlation
  // id too, and a request that fails in a pipe still has one to report.
  app.use(correlationMiddleware);

  app.setGlobalPrefix(config.PREFIX, {
    exclude: UNPREFIXED_ROUTES,
  });

  // Zod schemas declared on @Body/@Param are the single source for validation and
  // for the handler's TypeScript type.
  app.useGlobalPipes(new StandardSchemaValidationPipe());

  // Every failure leaves as RFC 9457 problem+json with a stable `type` slug.
  app.useGlobalFilters(new DomainExceptionFilter());

  // Drains in-flight requests and closes the connection pool before the process
  // exits, so a rolling deploy does not abort a booking mid-transaction.
  app.enableShutdownHooks();
};

export default appConfig;
