import type { Provider } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { HttpMetricsInterceptor } from '@commons/interceptors/http-metrics.interceptor.js';
import { PrometheusMetricsImplement } from '@commons/modules/metrics/implements/prometheus-metrics.implement.js';
import { IMetrics } from '@commons/modules/metrics/metrics.interface.js';

export const MetricsService: Provider = {
  provide: IMetrics,
  useClass: PrometheusMetricsImplement,
};

/** Registered here rather than in `app.config.ts` so Nest can inject the registry. */
export const HttpMetricsProvider: Provider = {
  provide: APP_INTERCEPTOR,
  useClass: HttpMetricsInterceptor,
};
