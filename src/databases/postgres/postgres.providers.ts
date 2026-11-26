import type { Provider } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { config } from '@configs/configuration.js';
import type { DB } from '@databases/postgres/schema.js';

export const POSTGRES_PROVIDER = {
  POOL: 'POSTGRES_POOL_PROVIDER',
  DB: 'POSTGRES_DB_PROVIDER',
};

export type Database = Kysely<DB>;

export const PostgresPoolProvider: Provider<pg.Pool> = {
  provide: POSTGRES_PROVIDER.POOL,
  useFactory: () =>
    new pg.Pool({
      connectionString: config.POSTGRES.URI,
      max: config.POSTGRES.POOL_MAX,
      statement_timeout: config.POSTGRES.STATEMENT_TIMEOUT_MS,
      application_name: config.SERVICE,
    }),
};

export const PostgresDatabaseProvider: Provider<Database> = {
  provide: POSTGRES_PROVIDER.DB,
  inject: [POSTGRES_PROVIDER.POOL],
  useFactory: (pool: pg.Pool) => new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }),
};
