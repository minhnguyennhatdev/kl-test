// `configs/configuration.ts` validates and freezes the environment at import.
// Integration suites get their real connection from a Testcontainers instance
// and inject it, so this only has to satisfy the schema.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgres://keyloop:keyloop@localhost:5432/keyloop';
