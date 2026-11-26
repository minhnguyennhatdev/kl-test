import { Controller, Get, Inject, Res } from '@nestjs/common';
import { ROUTER } from '@configs/route.config.js';
import { IMetrics } from '@commons/modules/metrics/metrics.interface.js';

interface MutableResponse {
  setHeader?(name: string, value: string): void;
}

@Controller()
export class MetricsController {
  constructor(@Inject(IMetrics) private readonly metrics: IMetrics) {}

  /** Prometheus exposition, outside the versioned prefix: scrapers are not API clients. */
  @Get(ROUTER.METRICS)
  async scrape(@Res({ passthrough: true }) response: MutableResponse): Promise<string> {
    const snapshot = await this.metrics.render();
    response.setHeader?.('content-type', snapshot.contentType);
    return snapshot.body;
  }
}
