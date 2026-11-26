import { defineConfig } from 'vitest/config';

// Integration and concurrency suites. They start a real PostgreSQL through
// Testcontainers, so they are deliberately kept out of the default `npm test`.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    setupFiles: ['tests/support/env.setup.ts'],
    include: ['tests/**/*.int-spec.ts'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
