import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { LogLevelSchema, MongoUriSchema, NodeEnvSchema, parseEnv } from '@re-crm/shared';

export const ApiEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MONGODB_URI: MongoUriSchema,
  LOG_LEVEL: LogLevelSchema,
});
export type ApiConfig = z.infer<typeof ApiEnvSchema>;

export function loadApiConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  return parseEnv('api', ApiEnvSchema, env);
}

/** Walk up from cwd to the monorepo root (pnpm-workspace.yaml). */
function findRepoRoot(start: string): string | undefined {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Load the shared root .env (real environment variables always win). */
function loadRootEnv(): void {
  const root = findRepoRoot(process.cwd());
  if (!root) return;
  const file = path.join(root, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file); // does not override existing variables
}

let cached: ApiConfig | undefined;
export function getConfig(): ApiConfig {
  if (!cached) {
    loadRootEnv();
    cached = loadApiConfig();
  }
  return cached;
}
export function resetConfigCache(): void {
  cached = undefined;
}
