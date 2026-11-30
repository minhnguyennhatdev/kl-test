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
