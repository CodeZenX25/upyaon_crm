import { z } from 'zod';
import { LogLevelSchema, MongoUriSchema, NodeEnvSchema, intEnv, parseEnv } from '@re-crm/shared';

export const WorkerEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MONGODB_URI: MongoUriSchema,
  LOG_LEVEL: LogLevelSchema,
  /** How often an idle outbox consumer polls for work. */
  OUTBOX_POLL_INTERVAL_MS: intEnv(1000, 50, 60_000),
  /** How long a claimed event stays locked before another worker may take it (crash recovery). */
  OUTBOX_LOCK_MS: intEnv(60_000, 1000, 3_600_000),
  /** Retry delay = min(cap, base * 2^(attempt-1)) with jitter. */
  OUTBOX_BACKOFF_BASE_MS: intEnv(5000, 100, 3_600_000),
  OUTBOX_BACKOFF_CAP_MS: intEnv(3_600_000, 1000, 86_400_000),
  /** How often the job that releases expired unit holds runs. */
  HOLD_EXPIRY_INTERVAL_MS: intEnv(60_000, 1000, 3_600_000),
  /** Most holds released per run; the next run continues (keeps one run short). */
  HOLD_EXPIRY_BATCH_SIZE: intEnv(500, 1, 10_000),
  /** How often to look for Meta pages that are due for a reconciliation or a token check. */
  META_MAINTENANCE_INTERVAL_MS: intEnv(60_000, 200, 3_600_000),
});
export type WorkerConfig = z.infer<typeof WorkerEnvSchema>;

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerConfig {
  return parseEnv('worker', WorkerEnvSchema, env);
}
