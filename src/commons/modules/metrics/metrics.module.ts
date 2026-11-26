import { Global, Module } from '@nestjs/common';
import { MetricsController } from '@commons/modules/metrics/metrics.controller.js';
import { IMetrics } from '@commons/modules/metrics/metrics.interface.js';
import { HttpMetricsProvider, MetricsService } from '@commons/modules/metrics/metrics.service.js';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [MetricsService, HttpMetricsProvider],
  exports: [IMetrics],
})
export class MetricsModule {}
