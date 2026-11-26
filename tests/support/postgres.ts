import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { runMigrations } from '@databases/postgres/migrator.js';
import type { DB } from '@databases/postgres/schema.js';

export interface TestDatabase {
  pool: pg.Pool;
  db: Kysely<DB>;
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

  const pool = new pg.Pool({ connectionString: container.getConnectionUri(), max: 12 });
  await runMigrations(pool);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });

  return {
    pool,
    db,
    async stop() {
      // Both, in this order. Stopping the container while a pooled connection is
      // still open surfaces as an unhandled 57P01 that Vitest reports as a test-run
      // error, which would hide a real failure next time.
      await db.destroy().catch(() => undefined);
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
