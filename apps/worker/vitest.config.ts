import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { MONGOMS_VERSION: process.env.MONGOMS_VERSION ?? '7.0.14' },
    globalSetup: ['./src/test/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      thresholds: { statements: 80, lines: 80, functions: 80, branches: 65 },
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/test/**',
        'src/index.ts',
        'src/seed.ts',
        'src/outbox/index.ts',
        'src/inventory/index.ts',
      ],
    },
  },
});
