import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./src/test/global-setup.ts'],
    env: {
      LOG_LEVEL: 'silent',
      // Safe default so tests never touch a real database through the root .env.
      MONGODB_URI: 'mongodb://127.0.0.1:1/test',
      JWT_ACCESS_SECRET: 'test-only-secret-0123456789-abcdefghijklmnop',
      COOKIE_SECURE: 'true',
    },
    include: ['src/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      thresholds: { statements: 80, lines: 80, functions: 80, branches: 65 },
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/test/**', 'src/instrumentation.ts'],
    },
  },
});
