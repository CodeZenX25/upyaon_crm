import { z } from 'zod';
import { ApiErrorSchema, AuthSessionSchema, type AuthSession } from '@re-crm/shared';

/** Every failure the UI can see is normalized to this: it never carries raw server text to show. */
export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const NETWORK_ERROR_CODE = 'NETWORK';
export const UNKNOWN_ERROR_CODE = 'UNKNOWN';

const EnvelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().nullable().optional(),
  error: ApiErrorSchema.nullable().optional(),
});

export interface RequestOptions<S extends z.ZodType | undefined = undefined> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Send this text as-is (e.g. a CSV file) instead of JSON. Use with contentType. */
  rawBody?: string;
  contentType?: string;
  query?: Record<string, string | number | undefined>;
  /** Send the Bearer token and refresh once on 401. Default true. */
  auth?: boolean;
  /** Validates `data` of a successful response. Without it the data is returned as unknown. */
  schema?: S;
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  /** Defaults to same origin: `/api/*` is proxied to the API by next.config.ts. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Typed fetch wrapper for the RE-CRM API.
 * - Access token lives in memory only (never localStorage).
 * - On 401 it refreshes ONCE (a single shared in-flight refresh, because refresh tokens rotate and a
 *   parallel second refresh would look like token reuse to the server) and retries the request once.
 * - If the refresh fails the session is cleared and subscribers get null (the UI logs the user out).
 */
export class ApiClient {
  private accessToken: string | null = null;
  private refreshing: Promise<AuthSession> | null = null;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly listeners = new Set<(session: AuthSession | null) => void>();

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  /** Subscribe to every new session (login, refresh) and to null when the session is lost. */
  subscribe(listener: (session: AuthSession | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Store a session obtained outside `request` (e.g. login). */
  setSession(session: AuthSession | null): void {
    this.accessToken = session?.accessToken ?? null;
    for (const l of this.listeners) l(session);
  }

  /** Rotate the refresh cookie into a new access token. Concurrent callers share one request. */
  refresh(): Promise<AuthSession> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<AuthSession> {
    try {
      const session = await this.send('/api/auth/refresh', {
        method: 'POST',
        auth: false,
        schema: AuthSessionSchema,
      });
      this.setSession(session);
      return session;
    } catch (err) {
      // Server said the session is dead: log out. A network blip keeps the session as it is.
      if (err instanceof ApiClientError && err.status > 0) this.setSession(null);
      throw err;
    }
  }

  async request<S extends z.ZodType | undefined = undefined>(
    path: string,
    options: RequestOptions<S> = {},
  ): Promise<S extends z.ZodType ? z.infer<S> : unknown> {
    const auth = options.auth ?? true;
    try {
      return await this.send(path, options);
    } catch (err) {
      if (!(auth && err instanceof ApiClientError && err.status === 401)) throw err;
      // One refresh + one retry. If the refresh fails, doRefresh already logged the user out.
      await this.refresh();
      return this.send(path, options);
    }
  }

  private async send<S extends z.ZodType | undefined>(
    path: string,
    options: RequestOptions<S>,
  ): Promise<S extends z.ZodType ? z.infer<S> : unknown> {
    const {
      method = 'GET',
      body,
      rawBody,
      contentType,
      query,
      auth = true,
      schema,
      signal,
    } = options;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (rawBody !== undefined) headers['Content-Type'] = contentType ?? 'text/plain';
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;

    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl + path + toQueryString(query), {
        method,
        headers,
        body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiClientError(NETWORK_ERROR_CODE, 'Network error', 0);
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new ApiClientError(
        res.ok ? UNKNOWN_ERROR_CODE : fallbackCode(res.status),
        'Unreadable response',
        res.status,
      );
    }
    const envelope = EnvelopeSchema.safeParse(json);
    if (!envelope.success) {
      throw new ApiClientError(UNKNOWN_ERROR_CODE, 'Unexpected response shape', res.status);
    }
    if (!envelope.data.success || !res.ok) {
      const e = envelope.data.error;
      throw new ApiClientError(
        e?.code ?? fallbackCode(res.status),
        e?.message ?? 'Request failed',
        res.status,
        e?.details,
      );
    }
    if (!schema) return envelope.data.data as never;
    const parsed = schema.safeParse(envelope.data.data);
    if (!parsed.success) {
      throw new ApiClientError(
        UNKNOWN_ERROR_CODE,
        'Response did not match the contract',
        res.status,
      );
    }
    return parsed.data as never;
  }
}

function fallbackCode(status: number): string {
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'SERVICE_UNAVAILABLE';
  return UNKNOWN_ERROR_CODE;
}

function toQueryString(query?: Record<string, string | number | undefined>): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}
