import { z } from 'zod';

export class ConfigError extends Error {
  constructor(
    public readonly app: string,
    public readonly issues: string[],
  ) {
    super(`Invalid configuration for ${app}:\n - ${issues.join('\n - ')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Validate environment variables against a zod schema. Fails fast with a
 * ConfigError that names the offending variables but NEVER echoes their values
 * (they may be secrets).
 */
export function parseEnv<S extends z.ZodType>(
  app: string,
  schema: S,
  env: Record<string, string | undefined>,
): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(app, issues);
  }
  return result.data;
}

export const NodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');
export const LogLevelSchema = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');
export const MongoUriSchema = z
  .string()
  .min(1, 'is required')
  .refine((v) => /^mongodb(\+srv)?:\/\//.test(v), 'must start with mongodb:// or mongodb+srv://');

/** "true"/"false" env value -> boolean. */
export const BooleanEnvSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** Integer env value (strings from process.env) with bounds and a default. */
export const intEnv = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

/** Comma separated list -> trimmed non-empty strings. */
export const CsvEnvSchema = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
