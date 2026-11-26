export interface MetricsSnapshot {
  contentType: string;
  body: string;
}

export interface HttpRequestSample {
  method: string;
  /** The route pattern, not the URL: `/appointments/:id` has bounded cardinality. */
  route: string;
  status: number;
  durationSeconds: number;
}

/**
 * The domain numbers an on-call engineer would actually alert on, behind an
 * interface so the domain never imports a metrics library and tests can run
 * without a registry.
 */
export interface IMetrics {
  httpRequest(sample: HttpRequestSample): void;
  appointmentCreated(serviceTypeCode: string): void;
  /**
   * A booking the workshop refused, labelled with the problem+json `type`. A
   * spike in `slot-unavailable` means availability data is going stale; a spike
   * in `no-bay-available` means one resource is hot. They are different pages.
   */
  bookingConflict(reason: string): void;
  availabilitySearch(durationSeconds: number): void;
  render(): Promise<MetricsSnapshot>;
}

export const IMetrics = Symbol('IMetrics');
