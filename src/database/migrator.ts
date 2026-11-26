import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Pool } from 'pg';

const LOCK_KEY = 8_164_253_907_001n;

export function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR ?? resolve(process.cwd(), 'migrations');
}

async function migrationFiles(): Promise<string[]> {
  const entries = await readdir(migrationsDir());
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

async function ensureRegistry(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function appliedMigrations(pool: Pool): Promise<string[]> {
  await ensureRegistry(pool);
  const { rows } = await pool.query<{ name: string }>(
    'SELECT name FROM schema_migration ORDER BY name',
  );
  return rows.map((row) => row.name);
}

export async function pendingMigrations(pool: Pool): Promise<string[]> {
  const [all, applied] = await Promise.all([migrationFiles(), appliedMigrations(pool)]);
  const done = new Set(applied);
  return all.filter((name) => !done.has(name));
}

/**
 * Forward-only. Each file runs inside its own transaction, so a failure leaves
 * the schema at the last complete migration. An advisory lock serialises
 * concurrent starters — several API replicas booting at once is normal.
 */
export async function runMigrations(pool: Pool): Promise<string[]> {
  await ensureRegistry(pool);
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY.toString()]);
    const pending = await pendingMigrations(pool);
    for (const name of pending) {
      const sql = await readFile(join(migrationsDir(), name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migration (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        applied.push(name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY.toString()]);
    client.release();
  }
}
