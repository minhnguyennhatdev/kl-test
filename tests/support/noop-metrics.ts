import type { MetricsService } from '@commons/modules/metrics/metrics.service.js';

/**
 * For unit and integration suites: the real service registers default process
 * metrics and needs a DataSource for its utilisation gauge. This double has the
 * same public surface and does nothing.
 */
export function noopMetrics(): MetricsService {
  const noop: Pick<MetricsService, keyof MetricsService> = {
    httpRequest() {},
    appointmentCreated() {},
    bookingConflict() {},
    availabilitySearch() {},
    async render() {
      return { contentType: 'text/plain', body: '' };
    },
  };
  return noop as MetricsService;
}
