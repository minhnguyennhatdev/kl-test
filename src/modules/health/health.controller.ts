import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import { ROUTER } from '@configs/route.config.js';
import { DatabaseHealthIndicator } from '@modules/health/indicators/database.health.js';

@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: DatabaseHealthIndicator,
  ) {}

  /** Liveness. No dependencies — restarting the container cannot fix Postgres. */
  @Get(ROUTER.HEALTH.LIVENESS)
  @HealthCheck()
  live() {
    return this.health.check([]);
  }

  /** Readiness. Everything this replica cannot serve a booking without. */
  @Get(ROUTER.HEALTH.READINESS)
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.database.connection(),
      () => this.database.migrations(),
    ]);
  }
}
