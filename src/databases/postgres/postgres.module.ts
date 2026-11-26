import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import type pg from 'pg';
import {
  POSTGRES_PROVIDER,
  PostgresDatabaseProvider,
  PostgresPoolProvider,
} from '@databases/postgres/postgres.providers.js';

@Global()
@Module({
  providers: [PostgresPoolProvider, PostgresDatabaseProvider],
  exports: [POSTGRES_PROVIDER.POOL, POSTGRES_PROVIDER.DB],
})
export class PostgresModule implements OnModuleDestroy {
  constructor(@Inject(POSTGRES_PROVIDER.POOL) private readonly pool: pg.Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
