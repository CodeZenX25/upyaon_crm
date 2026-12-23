import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  BooleanEnvSchema,
  CsvEnvSchema,
  LogLevelSchema,
  MongoUriSchema,
  NodeEnvSchema,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  intEnv,
  parseEnv,
} from '@re-crm/shared';

const OriginSchema = z.string().refine((v) => {
  try {
    return new URL(v).origin === v; // exact origin: scheme + host (+ port), no path, no "*"
  } catch {
    return false;
  }
}, 'must be an exact origin like https://app.example.com (no wildcard, no path)');

export const ApiEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MONGODB_URI: MongoUriSchema,
  LOG_LEVEL: LogLevelSchema,
  /** Comma separated exact origins allowed to call the API from a browser. Empty = none. */
  CORS_ALLOWED_ORIGINS: CsvEnvSchema.pipe(z.array(OriginSchema)),
  /** Trust X-Forwarded-For for the client IP. Only enable behind a proxy you control. */
  TRUST_PROXY: BooleanEnvSchema,
  RATE_LIMIT_LIMIT: intEnv(100, 1, 100_000),
  RATE_LIMIT_WINDOW_MS: intEnv(60_000, 1000, 86_400_000),
  MAX_BODY_BYTES: intEnv(1_048_576, 1024, 26_214_400),
  OUTBOX_MAX_ATTEMPTS: intEnv(OUTBOX_DEFAULT_MAX_ATTEMPTS, 1, 100),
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
