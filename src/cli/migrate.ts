import { config } from '@configs/configuration.js';
import { openDataSource, postgresOptions } from '@databases/postgres/data-source.js';
import { runMigrations } from '@databases/postgres/migrator.js';

const dataSource = await openDataSource(postgresOptions({ url: config.POSTGRES.URI, poolMax: 2 }));
try {
  const applied = await runMigrations(dataSource);
  console.log(applied.length ? `Applied:\n  ${applied.join('\n  ')}` : 'Already up to date.');
} finally {
  await dataSource.destroy();
}
