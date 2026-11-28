import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DataSource } from 'typeorm';

const LOCK_KEY = 8_164_253_907_001n;

/**
 * The migrations stay hand-written SQL rather than TypeORM migration classes.
 * They carry GiST exclusion constraints, range CHECKs and a trigger, none of
 * which TypeORM can generate, and keeping them as plain files means a reviewer
 * reads the invariant exactly as Postgres does.
 */
export function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR ?? resolve(process.cwd(), 'migrations');
}

async function migrationFiles(): Promise<string[]> {
  const entries = await readdir(migrationsDir());
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

async function ensureRegistry(dataSource: DataSource): Promise<void> {
  await dataSource.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function appliedMigrations(dataSource: DataSource): Promise<string[]> {
  await ensureRegistry(dataSource);
  const rows: { name: string }[] = await dataSource.query(
    'SELECT name FROM schema_migration ORDER BY name',
  );
  return rows.map((row) => row.name);
}

export async function pendingMigrations(dataSource: DataSource): Promise<string[]> {
  const [all, applied] = await Promise.all([migrationFiles(), appliedMigrations(dataSource)]);
  const done = new Set(applied);
  return all.filter((name) => !done.has(name));
}

/**
 * Forward-only. Each file runs inside its own transaction, so a failure leaves
 * the schema at the last complete migration. An advisory lock serialises
 * concurrent starters — several API replicas booting at once is normal. The lock
 * is session-scoped, so everything runs on one dedicated connection.
 */
export async function runMigrations(dataSource: DataSource): Promise<string[]> {
  await ensureRegistry(dataSource);
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  const applied: string[] = [];
  try {
    await runner.query('SELECT pg_advisory_lock($1)', [LOCK_KEY.toString()]);
    const pending = await pendingMigrations(dataSource);
    for (const name of pending) {
      const sql = await readFile(join(migrationsDir(), name), 'utf8');
      await runner.startTransaction();
      try {
        await runner.query(sql);
        await runner.query('INSERT INTO schema_migration (name) VALUES ($1)', [name]);
        await runner.commitTransaction();
        applied.push(name);
      } catch (error) {
        await runner.rollbackTransaction();
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    return applied;
  } finally {
    await runner.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY.toString()]);
    await runner.release();
  }
}
