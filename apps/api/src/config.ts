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

let cached: ApiConfig | undefined;
export function getConfig(): ApiConfig {
  cached ??= loadApiConfig();
  return cached;
}
export function resetConfigCache(): void {
  cached = undefined;
}
