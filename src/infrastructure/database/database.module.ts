import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { APP_ENV, type AppEnv } from '../../platform/config/env.js';
import type { DB } from './schema.js';

export const PG_POOL = Symbol('PG_POOL');
export const DATABASE = Symbol('DATABASE');

export type Database = Kysely<DB>;

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) =>
        new pg.Pool({
          connectionString: env.DATABASE_URL,
          max: env.DATABASE_POOL_MAX,
          statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
          application_name: 'service-scheduler',
        }),
    },
    {
      provide: DATABASE,
      inject: [PG_POOL],
      useFactory: (pool: pg.Pool) => new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }),
    },
  ],
  exports: [PG_POOL, DATABASE],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
