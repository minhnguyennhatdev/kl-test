import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { runMigrations } from '../../src/infrastructure/database/migrator.js';

export interface TestDatabase {
  pool: pg.Pool;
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

  const pool = new pg.Pool({ connectionString: container.getConnectionUri(), max: 8 });
  await runMigrations(pool);

  return {
    pool,
    async stop() {
      await pool.end();
      await container.stop();
    },
  };
}

export async function truncateBookings(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE appointment, appointment_event, idempotency_key, outbox RESTART IDENTITY CASCADE',
  );
}
