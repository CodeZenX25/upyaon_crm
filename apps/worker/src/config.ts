import { z } from 'zod';
import { LogLevelSchema, MongoUriSchema, NodeEnvSchema, parseEnv } from '@re-crm/shared';

export const WorkerEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MONGODB_URI: MongoUriSchema,
  LOG_LEVEL: LogLevelSchema,
});
export type WorkerConfig = z.infer<typeof WorkerEnvSchema>;

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerConfig {
  return parseEnv('worker', WorkerEnvSchema, env);
}
