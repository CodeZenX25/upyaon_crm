import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { MONGOMS_VERSION: process.env.MONGOMS_VERSION ?? '7.0.14', LOG_LEVEL: 'silent' },
    include: ['src/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      thresholds: { statements: 80, lines: 80, functions: 80, branches: 65 },
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/instrumentation.ts'],
    },
  },
});
