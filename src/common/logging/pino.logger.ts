import type { LoggerService } from '@nestjs/common';
import pino, { type Logger } from 'pino';
import type { AppEnv } from '../../config/env.js';

/**
 * Structured JSON to stdout. Every booking-related log line is expected to carry
 * correlationId / dealershipId / appointmentId, so the fields are declared here
 * rather than being invented per call site.
 */
export function createRootLogger(env: Pick<AppEnv, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
  return pino({
    level: env.LOG_LEVEL,
    base: { service: 'service-scheduler' },
    redact: {
      paths: [
        'customer.fullName',
        'customer.email',
        'customer.phone',
        'req.headers.authorization',
        'req.headers["idempotency-key"]',
      ],
      censor: '[redacted]',
    },
    transport:
      env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
  });
}

export class PinoLoggerService implements LoggerService {
  constructor(private readonly logger: Logger) {}

  private child(context?: unknown) {
    return typeof context === 'string' ? this.logger.child({ context }) : this.logger;
  }

  log(message: unknown, context?: unknown) {
    this.child(context).info(message as string);
  }

  error(message: unknown, stack?: unknown, context?: unknown) {
    this.child(context).error({ stack }, message as string);
  }

  warn(message: unknown, context?: unknown) {
    this.child(context).warn(message as string);
  }

  debug(message: unknown, context?: unknown) {
    this.child(context).debug(message as string);
  }

  verbose(message: unknown, context?: unknown) {
    this.child(context).trace(message as string);
  }

  fatal(message: unknown, context?: unknown) {
    this.child(context).fatal(message as string);
  }
}
