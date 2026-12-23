import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/seed.ts'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  // The shared package ships TypeScript source, so bundle it in.
  noExternal: ['@re-crm/shared'],
});
