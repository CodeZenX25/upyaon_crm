import { z } from 'zod';
import { NodeEnvSchema, parseEnv } from '@re-crm/shared';

export const WebEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  API_URL: z.url('must be a valid URL'),
});
export type WebConfig = z.infer<typeof WebEnvSchema>;

export function loadWebConfig(env: Record<string, string | undefined> = process.env): WebConfig {
  return parseEnv('web', WebEnvSchema, env);
}
