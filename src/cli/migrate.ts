import pg from 'pg';
import { config } from '@configs/configuration.js';
import { runMigrations } from '@databases/postgres/migrator.js';

const pool = new pg.Pool({ connectionString: config.POSTGRES.URI });
try {
  const applied = await runMigrations(pool);
  console.log(applied.length ? `Applied:\n  ${applied.join('\n  ')}` : 'Already up to date.');
} finally {
  await pool.end();
}
