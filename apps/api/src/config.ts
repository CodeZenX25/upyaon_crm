import { randomBytes } from 'node:crypto';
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

/** An optional setting; an empty value in .env counts as not set. */
const optionalEnv = <S extends z.ZodType>(schema: S) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

export const ApiEnvSchema = z
  .object({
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
    /** Largest accepted CSV upload for the unit import, in bytes (default 8 MiB). */
    IMPORT_MAX_BYTES: intEnv(8_388_608, 1024, 26_214_400),
    /** Most data rows one unit import may contain. */
    IMPORT_MAX_ROWS: intEnv(5000, 1, 50_000),

    // --- auth ---------------------------------------------------------------------------------
    /** HS256 signing key for access tokens: at least 32 chars of randomness. Never commit it. */
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_ISSUER: z.string().min(1).default('re-crm-api'),
    JWT_AUDIENCE: z.string().min(1).default('re-crm'),
    /** Sliding lifetime of one refresh token. */
    REFRESH_TOKEN_TTL_DAYS: intEnv(30, 1, 90),
    /** Absolute lifetime of a token family: the user must log in again after this. */
    REFRESH_FAMILY_MAX_DAYS: intEnv(90, 1, 365),
    REFRESH_COOKIE_NAME: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,40}$/)
      .default('refresh_token'),
    /** Secure flag on the refresh cookie. Only set false for plain-http local development. */
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** lax/strict when web and api share a registrable domain; none (needs Secure) otherwise. */
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    /** Optional cookie Domain, e.g. .example.com to share between web.example.com and api.example.com. */
    COOKIE_DOMAIN: z.string().optional(),
    /** Public URL of the web app: used to build password reset and invite links. */
    APP_URL: z.url().default('http://localhost:3000'),
    /** Per-IP limit for auth endpoints (login, forgot/reset password, refresh). */
    AUTH_RATE_LIMIT_LIMIT: intEnv(10, 1, 10_000),
    AUTH_RATE_LIMIT_WINDOW_MS: intEnv(60_000, 1000, 86_400_000),

    // --- public lead capture ---------------------------------------------------------------
    /** Public URL of THIS api, put into the generated form snippets (the page posts here). */
    PUBLIC_API_URL: z.url().default('http://localhost:3001'),
    /** Per IP and form: submissions per window. */
    PUBLIC_FORM_RATE_LIMIT_LIMIT: intEnv(10, 1, 10_000),
    PUBLIC_FORM_RATE_LIMIT_WINDOW_MS: intEnv(60_000, 1000, 86_400_000),
    /** Per form, all visitors together: stops a distributed flood from filling the CRM. */
    PUBLIC_FORM_GLOBAL_LIMIT: intEnv(300, 1, 1_000_000),
    /** Largest accepted public form body, in bytes. */
    PUBLIC_FORM_MAX_BODY_BYTES: intEnv(20_480, 1024, 1_048_576),
    /** How long a submission id is remembered, so a replay is recognised. */
    PUBLIC_FORM_REPLAY_TTL_HOURS: intEnv(24, 1, 720),

    // --- Meta Lead Ads (optional as a group: without it the integration reports "not set up") ---
    /** 32 random bytes, base64. Encrypts access tokens at rest (AES-256-GCM). */
    SECRETS_ENCRYPTION_KEY: optionalEnv(
      z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64'),
    ),
    /** App secret from the Meta app dashboard: checks webhook signatures. */
    META_APP_SECRET: optionalEnv(z.string().min(16)),
    /** Any long random text; the same value is typed into the Meta webhook settings. */
    META_WEBHOOK_VERIFY_TOKEN: optionalEnv(z.string().min(16)),
    /** Like "v27.0". No default on purpose: choose it from Meta's current changelog. */
    META_GRAPH_API_VERSION: optionalEnv(z.string().regex(/^v\d+\.\d+$/, 'must look like v27.0')),
    META_GRAPH_BASE_URL: z
      .url()
      .default('https://graph.facebook.com')
      .refine(
        (v) => /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(v),
        'must use https (tokens are sent to it)',
      ),
    /** Fields requested for each lead. */
    META_LEAD_FIELDS: z
      .string()
      .regex(/^[a-z_]+(,[a-z_]+)*$/)
      .default(
        'id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data,custom_disclaimer_responses',
      ),
    META_GRAPH_TIMEOUT_MS: intEnv(10_000, 500, 20_000),
    META_RECONCILE_INTERVAL_HOURS: intEnv(24, 1, 168),
    /** How far back a reconciliation looks (further if earlier runs were missed). */
    META_RECONCILE_LOOKBACK_HOURS: intEnv(72, 2, 2160),
    META_TOKEN_WARNING_DAYS: intEnv(14, 1, 60),
  })
  .superRefine((env, ctx) => {
    if (env.COOKIE_SAMESITE === 'none' && !env.COOKIE_SECURE)
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAMESITE'],
        message: 'SameSite=none requires COOKIE_SECURE=true',
      });
    if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE)
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    if (env.NODE_ENV === 'production' && /^(dev|change|test|example)/i.test(env.JWT_ACCESS_SECRET))
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'looks like a placeholder; generate a random one',
      });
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
/**
 * For the worker, which runs the same services as the api. It never signs or checks access tokens,
 * so it must not need the signing key: a throwaway one satisfies the schema.
 */
export function loadConfigForWorker(): ApiConfig {
  loadRootEnv();
  cached = loadApiConfig({
    ...process.env,
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'),
  });
  return cached;
}
export function resetConfigCache(): void {
  cached = undefined;
}
