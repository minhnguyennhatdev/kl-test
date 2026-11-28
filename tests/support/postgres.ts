import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { DataSource, DataSourceOptions } from 'typeorm';
import { openDataSource, postgresOptions } from '@databases/postgres/data-source.js';
import { runMigrations } from '@databases/postgres/migrator.js';

export interface TestDatabase {
  /** Raw driver access for fixtures and for tests that must bypass the application. */
  pool: pg.Pool;
  /** What the application's repositories run on. */
  dataSource: DataSource;
  /** The options `dataSource` was built from, for a suite that needs its own. */
  options: DataSourceOptions;
  stop(): Promise<void>;
}

/**
 * A real PostgreSQL, deliberately. The invariant under test IS a Postgres
 * feature — an in-memory fake or a mocked repository would assert nothing.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'postgres:16-alpine',
  ).start();

  const options = postgresOptions({ url: container.getConnectionUri(), poolMax: 12 });
  const dataSource = await openDataSource(options);
  await runMigrations(dataSource);
  const pool = new pg.Pool({ connectionString: container.getConnectionUri(), max: 12 });

  return {
    pool,
    dataSource,
    options,
    async stop() {
      // Both, before the container. Stopping the container while a pooled
      // connection is still open surfaces as an unhandled 57P01 that Vitest
      // reports as a test-run error, which would hide a real failure next time.
      if (dataSource.isInitialized) {
        await dataSource.destroy().catch(() => undefined);
      }
      if (!pool.ended) {
        await pool.end().catch(() => undefined);
      }
      await container.stop();
    },
  };
}

export async function truncateBookings(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE appointment, appointment_event, idempotency_key, outbox, resource_blackout RESTART IDENTITY CASCADE',
  );
}
