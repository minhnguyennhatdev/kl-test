import { NestFactory } from '@nestjs/core';
import { NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from '@app';
import appConfig from '@configs/app.config.js';
import { config } from '@configs/configuration.js';
import { SystemLogger } from '@commons/modules/logger/system-logger.js';

async function bootstrap() {
  const app = await NestFactory.create<NestNodeApplication>(AppModule, new NodeAdapter(), {
    bufferLogs: true,
  });

  app.useLogger(app.get(SystemLogger));

  await appConfig(app);

  await app.listen(config.PORT, '0.0.0.0');
}

await bootstrap();
