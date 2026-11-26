import type { DomainErrorCode } from '@commons/constants/exception.js';

/**
 * Thrown by the pure domain. It carries a machine-readable code rather than an
 * HTTP status, because the domain does not know it is behind HTTP — the API layer
 * maps the code to a problem+json response.
 */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
