import { Injectable, type LoggerService } from '@nestjs/common';
import pino, { type Logger } from 'pino';
import { currentContext } from '@commons/modules/correlation/correlation.context.js';
import { config } from '@configs/configuration.js';

/**
 * Structured JSON to stdout. Booking log lines are expected to carry
 * correlationId / dealershipId / appointmentId, so the redaction list is declared
 * once here rather than being remembered at each call site.
 */
function createRootLogger(): Logger {
  return pino({
    level: config.LOG_LEVEL,
    base: { service: config.SERVICE },
    // Every line emitted while handling a request carries its correlation id,
    // without any call site having to pass one.
    mixin: () => ({ ...currentContext() }),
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
    transport: config.IS_PRODUCTION
      ? undefined
      : { target: 'pino-pretty', options: { singleLine: true } },
  });
}

@Injectable()
export class SystemLogger implements LoggerService {
  private readonly logger = createRootLogger();

  private child(context?: unknown): Logger {
    return typeof context === 'string' ? this.logger.child({ context }) : this.logger;
  }

  log(message: unknown, context?: unknown): void {
    this.child(context).info(message as string);
  }

  error(message: unknown, stack?: unknown, context?: unknown): void {
    this.child(context).error({ stack }, message as string);
  }

  warn(message: unknown, context?: unknown): void {
    this.child(context).warn(message as string);
  }

  debug(message: unknown, context?: unknown): void {
    this.child(context).debug(message as string);
  }

  verbose(message: unknown, context?: unknown): void {
    this.child(context).trace(message as string);
  }

  fatal(message: unknown, context?: unknown): void {
    this.child(context).fatal(message as string);
  }
}
