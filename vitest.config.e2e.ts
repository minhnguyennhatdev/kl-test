import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    setupFiles: ['tests/support/env.setup.ts'],
    include: ['tests/**/*.e2e-spec.ts'],
  },
});
