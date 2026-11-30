import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { HttpMetricsInterceptor } from '@commons/interceptors/http-metrics.interceptor.js';
import { MetricsController } from '@commons/modules/metrics/metrics.controller.js';
import { MetricsService } from '@commons/modules/metrics/metrics.service.js';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [
    MetricsService,
    // Registered here rather than in `app.config.ts` so Nest can inject the registry.
    { provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor },
  ],
  exports: [MetricsService],
})
export class MetricsModule {}
