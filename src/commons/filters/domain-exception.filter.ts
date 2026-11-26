import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { DOMAIN_ERROR_STATUS } from '@commons/constants/exception.js';
import { isDomainError } from '@commons/exceptions/domain.exception.js';
import { currentContext } from '@commons/modules/correlation/correlation.context.js';

interface ProblemDocument {
  type: string;
  title: string;
  status: number;
  detail?: string;
  [key: string]: unknown;
}

/**
 * Every failure leaves this service as RFC 9457 problem+json, with a stable
 * `type` slug the caller can branch on. A booking client has to tell "that slot
 * just went" apart from "this car cannot be booked here at all", and it should
 * not have to read English to do it.
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse();
    const request = http.getRequest();
    const problem = this.toProblem(exception, request?.url);
    const correlationId = currentContext()?.correlationId;
    if (correlationId) problem.correlationId = correlationId;

    if (problem.status >= 500) {
      this.logger.error(
        `${problem.title}: ${problem.detail ?? ''}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    response.status(problem.status);
    response.setHeader?.('content-type', 'application/problem+json');
    response.json(problem);
  }

  private toProblem(exception: unknown, instance?: string): ProblemDocument {
    if (isDomainError(exception)) {
      const status = DOMAIN_ERROR_STATUS[exception.code] ?? HttpStatus.UNPROCESSABLE_ENTITY;
      return {
        type: exception.code,
        title: titleFor(exception.code),
        status,
        detail: exception.message,
        ...exception.detail,
        ...(instance ? { instance } : {}),
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const detail =
        typeof body === 'string'
          ? body
          : (((body as Record<string, unknown>)?.message as string) ?? exception.message);
      return {
        type: slugify(HttpStatus[status] ?? 'error'),
        title: titleFor(slugify(HttpStatus[status] ?? 'error')),
        status,
        detail,
        ...(typeof body === 'object' && body !== null
          ? omit(body as Record<string, unknown>, ['message', 'statusCode', 'error'])
          : {}),
        ...(instance ? { instance } : {}),
      };
    }

    return {
      type: 'internal-error',
      title: 'Internal error',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'The request could not be completed.',
      ...(instance ? { instance } : {}),
    };
  }
}

function titleFor(code: string): string {
  const words = code.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/_/g, '-');
}

function omit(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}
