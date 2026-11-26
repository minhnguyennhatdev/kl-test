import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type pg from 'pg';
import { PG_POOL } from '../../infrastructure/database/database.module.js';
import { pendingMigrations } from '../../infrastructure/database/migrator.js';

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

  connection(key = 'database') {
    return this.health
      .check(key)
      .attempt(async () => {
        const { rows } = await this.pool.query<{ version: string }>('SELECT version() AS version');
        return rows[0]?.version ?? 'unknown';
      })
      .withSuccessData((version) => ({ version }))
      .withTimeout('2s');
  }

  /**
   * Readiness, not liveness: a replica whose schema is behind must not take
   * traffic, because the booking invariants it relies on may not exist yet.
   */
  migrations(key = 'migrations') {
    return this.health
      .check(key)
      .attempt(async () => {
        const pending = await pendingMigrations(this.pool);
        if (pending.length > 0) {
          throw new Error(`${pending.length} migration(s) pending: ${pending.join(', ')}`);
        }
        return pending.length;
      })
      .withSuccessData(() => ({ pending: 0 }))
      .withTimeout('2s');
  }
}
