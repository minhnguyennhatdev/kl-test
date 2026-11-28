import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { appPostgresOptions } from '@databases/postgres/data-source.js';

/**
 * The application's one `DataSource`. `TypeOrmModule.forRoot` registers it
 * globally and destroys it on shutdown; inject it with `@InjectDataSource()`.
 */
@Module({
  imports: [TypeOrmModule.forRoot(appPostgresOptions())],
})
export class PostgresModule {}
