import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/seed.ts'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  // These packages ship TypeScript source, so bundle them in.
  noExternal: ['@re-crm/shared', '@re-crm/api'],
});
