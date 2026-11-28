import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { pendingMigrations } from '@databases/postgres/migrator.js';

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  connection(key = 'database') {
    return this.health
      .check(key)
      .attempt(async () => {
        const rows: { version: string }[] = await this.dataSource.query(
          'SELECT version() AS version',
        );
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
        const pending = await pendingMigrations(this.dataSource);
        if (pending.length > 0) {
          throw new Error(`${pending.length} migration(s) pending: ${pending.join(', ')}`);
        }
        return pending.length;
      })
      .withSuccessData(() => ({ pending: 0 }))
      .withTimeout('2s');
  }
}
