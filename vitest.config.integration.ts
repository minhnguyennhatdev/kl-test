import { defineConfig } from 'vitest/config';

// Integration + concurrency suites. They start a real PostgreSQL via
// Testcontainers, so they are deliberately kept out of the default `npm test`.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/integration/**/*.int-spec.ts', 'test/concurrency/**/*.int-spec.ts'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
