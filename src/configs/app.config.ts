import type { INestApplication } from '@nestjs/common';
import { config } from '@configs/configuration.js';
import { UNPREFIXED_ROUTES } from '@configs/route.config.js';

const appConfig = async (app: INestApplication): Promise<void> => {
  app.setGlobalPrefix(config.PREFIX, {
    exclude: UNPREFIXED_ROUTES,
  });

  // Drains in-flight requests and closes the connection pool before the process
  // exits, so a rolling deploy does not abort a booking mid-transaction.
  app.enableShutdownHooks();
};

export default appConfig;
