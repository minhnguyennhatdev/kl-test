import { NestFactory } from '@nestjs/core';
import { NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import { appEnv } from './platform/config/env.js';
import { PinoLoggerService, createRootLogger } from './platform/logging/pino.logger.js';

async function bootstrap() {
  const app = await NestFactory.create<NestNodeApplication>(AppModule, new NodeAdapter(), {
    bufferLogs: true,
  });

  const env = appEnv();
  app.useLogger(new PinoLoggerService(createRootLogger(env)));
  // Lets Nest drain in-flight requests and close the pool before the process exits.
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
}

await bootstrap();
