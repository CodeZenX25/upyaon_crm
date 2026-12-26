import { defineConfig } from 'vitest/config';

export default defineConfig({
  // tsconfig has "jsx": "preserve" for Next.js; tests need the JSX transformed.
  esbuild: { jsx: 'automatic' },
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
});
