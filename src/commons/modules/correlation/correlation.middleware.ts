import { randomUUID } from 'node:crypto';
import { type RequestContext, runWithContext } from './correlation.context.js';

export const CORRELATION_HEADER = 'x-correlation-id';

interface MiddlewareRequest {
  headers?: Record<string, string | string[] | undefined>;
}

interface MiddlewareResponse {
  setHeader?(name: string, value: string): void;
}

function first(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.trim() || undefined;
}

/**
 * Accepts a caller's correlation id so one booking can be followed across
 * services, and generates one otherwise. It is echoed in the response header and
 * repeated in every problem+json body, so a reviewer with a failing cURL can go
 * straight to the log lines for that request.
 */
export function correlationMiddleware(
  request: MiddlewareRequest,
  response: MiddlewareResponse,
  next: () => void,
): void {
  const context: RequestContext = {
    correlationId: first(request.headers?.[CORRELATION_HEADER]) ?? randomUUID(),
    dealershipId: first(request.headers?.['x-dealership-id']),
  };

  response.setHeader?.(CORRELATION_HEADER, context.correlationId);
  runWithContext(context, next);
}
