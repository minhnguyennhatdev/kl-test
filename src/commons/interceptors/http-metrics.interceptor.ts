import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { tap } from 'rxjs';
import { DOMAIN_ERROR_STATUS } from '@commons/constants/exception.js';
import { isDomainError } from '@commons/exceptions/domain.exception.js';
import { IMetrics } from '@commons/modules/metrics/metrics.interface.js';

const NANOS_PER_SECOND = 1e9;

/**
 * RED for every route, labelled with the route *pattern*. Labelling with the URL
 * would put an appointment id in a label and give Prometheus one time series per
 * booking, which is the classic way to take out a monitoring system with your own
 * instrumentation.
 */
@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(
    @Inject(IMetrics) private readonly metrics: IMetrics,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const startedAt = process.hrtime.bigint();
    const http = context.switchToHttp();
    const method = String(http.getRequest()?.method ?? 'UNKNOWN').toUpperCase();
    const route = this.routeOf(context);

    const record = (status: number) =>
      this.metrics.httpRequest({
        method,
        route,
        status,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / NANOS_PER_SECOND,
      });

    return next.handle().pipe(
      tap({
        next: () => record(Number(http.getResponse()?.statusCode) || 200),
        error: (error: unknown) => record(statusOf(error)),
      }),
    );
  }

  /** Reconstructed from route metadata; the global prefix is deliberately left off. */
  private routeOf(context: ExecutionContext): string {
    const controller = this.reflector.get<string>(PATH_METADATA, context.getClass()) ?? '';
    const handler = this.reflector.get<string>(PATH_METADATA, context.getHandler()) ?? '';
    const path = `/${controller}/${handler}`.replace(/\/+/g, '/');
    return path.length > 1 ? path.replace(/\/$/, '') : '/';
  }
}

function statusOf(error: unknown): number {
  if (isDomainError(error)) return DOMAIN_ERROR_STATUS[error.code] ?? 422;
  if (error instanceof HttpException) return error.getStatus();
  return 500;
}
