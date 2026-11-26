import { Injectable } from '@nestjs/common';
import type {
  HttpRequestSample,
  IMetrics,
  MetricsSnapshot,
} from '@commons/modules/metrics/metrics.interface.js';

/** For unit and integration suites: the real registry is global, shared state. */
@Injectable()
export class NoopMetricsImplement implements IMetrics {
  httpRequest(_sample: HttpRequestSample): void {}
  appointmentCreated(_serviceTypeCode: string): void {}
  bookingConflict(_reason: string): void {}
  availabilitySearch(_durationSeconds: number): void {}

  async render(): Promise<MetricsSnapshot> {
    return { contentType: 'text/plain', body: '' };
  }
}
