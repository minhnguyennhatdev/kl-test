import { DataSource, type DataSourceOptions } from 'typeorm';
import { config } from '@configs/configuration.js';
import { ENTITIES } from '@databases/postgres/entities.js';

export interface PostgresConnection {
  url: string;
  poolMax?: number;
  statementTimeoutMs?: number;
}

/**
 * One definition of the connection, shared by the Nest module, the CLIs and the
 * integration suites, so all three talk to Postgres the same way.
 *
 * `synchronize` and `migrationsRun` are off for good: the schema is the SQL in
 * `migrations/`, applied by `migrator.ts`. Letting TypeORM derive DDL from the
 * entities would silently drop the exclusion constraints the booking invariant
 * lives in (ADR 0002).
 */
export function postgresOptions(connection: PostgresConnection): DataSourceOptions {
  return {
    type: 'postgres',
    url: connection.url,
    entities: ENTITIES,
    synchronize: false,
    migrationsRun: false,
    logging: false,
    extra: {
      max: connection.poolMax ?? 10,
      application_name: config.SERVICE,
      ...(connection.statementTimeoutMs
        ? { statement_timeout: connection.statementTimeoutMs }
        : {}),
    },
  };
}

export function appPostgresOptions(): DataSourceOptions {
  return postgresOptions({
    url: config.POSTGRES.URI,
    poolMax: config.POSTGRES.POOL_MAX,
    statementTimeoutMs: config.POSTGRES.STATEMENT_TIMEOUT_MS,
  });
}

/** For code outside Nest — the CLIs and the test suites. The caller destroys it. */
export async function openDataSource(options: DataSourceOptions): Promise<DataSource> {
  return new DataSource(options).initialize();
}
