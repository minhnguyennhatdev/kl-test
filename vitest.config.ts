import { defineConfig } from 'vitest/config';

// Unit and property suites. Everything here is pure: no Docker, no network.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    setupFiles: ['tests/support/env.setup.ts'],
    include: ['tests/**/*.spec.ts'],
  },
});
