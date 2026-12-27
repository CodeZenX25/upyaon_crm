/** Thin client for the few Graph API calls the lead integration needs. */
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../../config';
import { ServiceUnavailableError } from '../../lib/errors';
import { parseJsonExact } from './json';

export type GraphErrorKind =
  'TOKEN_INVALID' | 'RATE_LIMITED' | 'GRAPH_REJECTED' | 'GRAPH_UNAVAILABLE' | 'INVALID_RESPONSE';

/** Carries codes only. Meta's own message, the URL and the token are never put into an error. */
export class MetaGraphError extends Error {
  constructor(
    readonly kind: GraphErrorKind,
    readonly httpStatus: number | null = null,
    readonly graphCode: number | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(`${kind} (http ${httpStatus ?? 'none'}, code ${graphCode ?? 'none'})`);
    this.name = 'MetaGraphError';
  }
}

/** Environment variables the integration needs and that are not set. */
export function missingMetaConfig(): string[] {
  const c = getConfig();
  return (
    [
      'SECRETS_ENCRYPTION_KEY',
      'META_APP_SECRET',
      'META_WEBHOOK_VERIFY_TOKEN',
      'META_GRAPH_API_VERSION',
    ] as const
  ).filter((k) => !c[k]);
}

export function requireMetaConfig(): { appSecret: string; version: string } {
  const c = getConfig();
  if (missingMetaConfig().length > 0 || !c.META_APP_SECRET || !c.META_GRAPH_API_VERSION)
    throw new ServiceUnavailableError('The Meta integration is not configured', {
      code: ERROR_CODES.META_NOT_CONFIGURED,
    });
  return { appSecret: c.META_APP_SECRET, version: c.META_GRAPH_API_VERSION };
}

// https://developers.facebook.com/docs/graph-api/overview/rate-limiting/
const RATE_CODES = new Set([4, 17, 32, 613]);
const isRateCode = (code: number) => RATE_CODES.has(code) || (code >= 80_000 && code < 80_100);
const DEFAULT_RATE_WAIT_MS = 5 * 60_000;
const MAX_RATE_WAIT_MS = 6 * 3_600_000;

/** How long Meta asks us to wait: Retry-After, or minutes in X-Business-Use-Case-Usage. */
function rateWaitMs(headers: Headers): number {
  const seconds = Number(headers.get('retry-after'));
  let ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  const minutes = [
    ...(headers.get('x-business-use-case-usage') ?? '').matchAll(
      /"estimated_time_to_regain_access"\s*:\s*(\d+)/g,
    ),
  ].map((m) => Number(m[1]));
  ms = Math.max(ms, ...minutes.map((m) => m * 60_000));
  return Math.min(ms || DEFAULT_RATE_WAIT_MS, MAX_RATE_WAIT_MS);
}

const ErrorSchema = z.object({
  error: z.object({ code: z.number().optional(), is_transient: z.boolean().optional() }),
});

function toError(status: number, body: unknown, headers: Headers): MetaGraphError {
  const parsed = ErrorSchema.safeParse(body);
  const code = parsed.success ? (parsed.data.error.code ?? null) : null;
  if (status === 429 || (code !== null && isRateCode(code)))
    return new MetaGraphError('RATE_LIMITED', status, code, rateWaitMs(headers));
  if (code === 190 || code === 102 || status === 401)
    return new MetaGraphError('TOKEN_INVALID', status, code);
  if (
    status >= 500 ||
    code === 1 ||
    code === 2 ||
    (parsed.success && parsed.data.error.is_transient)
  )
    return new MetaGraphError('GRAPH_UNAVAILABLE', status, code);
  return new MetaGraphError('GRAPH_REJECTED', status, code);
}

interface Call<S extends z.ZodType> {
  token: string;
  params?: Record<string, string>;
  method?: 'GET' | 'POST';
  schema: S;
  /** App tokens ("id|secret") carry the secret already. */
  proof?: boolean;
}

async function call<S extends z.ZodType>(path: string, c: Call<S>): Promise<z.output<S>> {
  const { appSecret, version } = requireMetaConfig();
  const config = getConfig();
  const url = new URL(`${config.META_GRAPH_BASE_URL.replace(/\/$/, '')}/${version}/${path}`);
  for (const [k, v] of Object.entries(c.params ?? {})) url.searchParams.set(k, v);
  if (c.proof !== false)
    url.searchParams.set(
      'appsecret_proof',
      createHmac('sha256', appSecret).update(c.token).digest('hex'),
    );

  let status: number;
  let headers: Headers;
  let text: string;
  try {
    const res = await fetch(url, {
      method: c.method ?? 'GET',
      // In a header, not the URL: URLs end up in logs.
      headers: { authorization: `Bearer ${c.token}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(config.META_GRAPH_TIMEOUT_MS),
    });
    ({ status, headers } = res);
    text = await res.text();
  } catch {
    throw new MetaGraphError('GRAPH_UNAVAILABLE');
  }
  let body: unknown = null;
  try {
    body = parseJsonExact(text);
  } catch {
    if (status < 400) throw new MetaGraphError('INVALID_RESPONSE', status);
  }
  if (status >= 400 || ErrorSchema.safeParse(body).success) throw toError(status, body, headers);
  const parsed = c.schema.safeParse(body);
  if (!parsed.success) throw new MetaGraphError('INVALID_RESPONSE', status);
  return parsed.data;
}

const Id = z.union([z.string(), z.number()]).transform(String);
const Text = z.string().nullish();
const GraphLeadSchema = z.object({
  id: Id,
  created_time: z.string(),
  ad_id: Id.nullish(),
  ad_name: Text,
  adset_id: Id.nullish(),
  adset_name: Text,
  campaign_id: Id.nullish(),
  campaign_name: Text,
  form_id: Id.nullish(),
  is_organic: z.union([z.boolean(), z.string(), z.number()]).nullish(),
  platform: Text,
  field_data: z
    .array(
      z.object({
        name: z.string(),
        values: z.array(z.union([z.string(), z.number(), z.boolean()]).transform(String)),
      }),
    )
    .default([]),
  custom_disclaimer_responses: z
    .array(z.object({ is_checked: z.union([z.string(), z.boolean(), z.number()]).nullish() }))
    .nullish(),
});
export type GraphLead = z.output<typeof GraphLeadSchema>;

const GraphFormSchema = z.object({
  id: Id,
  name: Text,
  questions: z.array(z.object({ key: z.string(), label: Text })).nullish(),
});
export type GraphForm = z.output<typeof GraphFormSchema>;

const pageOf = <S extends z.ZodType>(item: S) =>
  z.object({
    data: z.array(item),
    // paging.next is ignored on purpose: that URL contains the access token.
    paging: z
      .object({ cursors: z.object({ after: z.string().optional() }).optional(), next: Text })
      .optional(),
  });

const PAGE_SIZE = 100;
const MAX_PAGES = 1000;

/** Follow the cursors, one page at a time. */
async function* paged<S extends z.ZodType>(
  path: string,
  token: string,
  params: Record<string, string>,
  item: S,
): AsyncGenerator<Array<z.output<S>>> {
  let after: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await call(path, {
      token,
      params: { ...params, limit: String(PAGE_SIZE), ...(after ? { after } : {}) },
      schema: pageOf(item),
    });
    yield page.data as Array<z.output<S>>;
    const next = page.paging?.cursors?.after;
    if (!page.paging?.next || !next || next === after) return;
    after = next;
  }
  throw new MetaGraphError('INVALID_RESPONSE'); // never report a cut-off list as complete
}

export const fetchLead = (leadgenId: string, token: string): Promise<GraphLead> =>
  call(leadgenId, {
    token,
    params: { fields: getConfig().META_LEAD_FIELDS },
    schema: GraphLeadSchema,
  });

const FORM_FIELDS = 'id,name,questions';
export const fetchForm = (formId: string, token: string): Promise<GraphForm> =>
  call(formId, { token, params: { fields: FORM_FIELDS }, schema: GraphFormSchema });

export const listForms = (pageId: string, token: string) =>
  paged(`${pageId}/leadgen_forms`, token, { fields: FORM_FIELDS }, GraphFormSchema);

const LeadRefSchema = z.object({ id: Id, created_time: z.string(), ad_id: Id.nullish() });
export const listFormLeads = (formId: string, token: string, since: Date) =>
  paged(
    `${formId}/leads`,
    token,
    {
      fields: 'id,created_time,ad_id',
      filtering: JSON.stringify([
        {
          field: 'time_created',
          operator: 'GREATER_THAN',
          value: Math.floor(since.getTime() / 1000),
        },
      ]),
    },
    LeadRefSchema,
  );

/** The page's name, and its own token when `token` belongs to a user or system user. */
export const fetchPage = (pageId: string, token: string) =>
  call(pageId, {
    token,
    params: { fields: 'id,name,access_token' },
    schema: z.object({ id: Id, name: Text, access_token: Text }),
  });

/** Ask Meta to send this page's new leads to the app's webhook. */
export const subscribePage = (pageId: string, token: string) =>
  call(`${pageId}/subscribed_apps`, {
    token,
    method: 'POST',
    params: { subscribed_fields: 'leadgen' },
    schema: z.object({ success: z.union([z.boolean(), z.string()]) }),
  });

export interface TokenInfo {
  valid: boolean;
  appId: string | null;
  /** The sooner of token expiry and data access expiry; null = never. */
  expiresAt: Date | null;
  scopes: string[];
}

export async function inspectToken(appId: string, token: string): Promise<TokenInfo> {
  const { appSecret } = requireMetaConfig();
  const { data } = await call('debug_token', {
    token: `${appId}|${appSecret}`,
    proof: false,
    params: { input_token: token },
    schema: z.object({
      data: z.object({
        is_valid: z.boolean(),
        app_id: Id.nullish(),
        expires_at: z.number().nullish(),
        data_access_expires_at: z.number().nullish(),
        scopes: z.array(z.string()).nullish(),
      }),
    }),
  });
  const times = [data.expires_at, data.data_access_expires_at].filter((t): t is number => !!t);
  return {
    valid: data.is_valid,
    appId: data.app_id ?? null,
    expiresAt: times.length > 0 ? new Date(Math.min(...times) * 1000) : null,
    scopes: data.scopes ?? [],
  };
}
