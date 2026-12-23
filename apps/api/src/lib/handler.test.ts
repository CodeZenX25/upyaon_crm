import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ERROR_CODES } from '@re-crm/shared';
import { resetConfigCache } from '../config';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
} from './errors';
import type { AppError } from './errors';
import { preflight, reply, withApi } from './handler';
import { MemoryRateLimiter, setRateLimiter } from './rate-limit';
import type { RateLimiter } from './rate-limit';

const req = (init: { method?: string; headers?: Record<string, string>; path?: string } = {}) =>
  new NextRequest(`http://localhost${init.path ?? '/api/test'}`, {
    method: init.method ?? 'GET',
    headers: init.headers,
  });

beforeEach(() => {
  setRateLimiter(new MemoryRateLimiter());
  resetConfigCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
});

describe('withApi: success path', () => {
  it('wraps data in the standard envelope with request id and security headers', async () => {
    const res = await withApi(async () => ({ hello: 'world' }))(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { hello: 'world' }, error: null });
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('supports reply() for status and headers, and null for no data', async () => {
    const created = await withApi(async () =>
      reply({ id: 1 }, { status: 201, headers: { Location: '/x/1' } }),
    )(req());
    expect(created.status).toBe(201);
    expect(created.headers.get('location')).toBe('/x/1');
    const empty = await withApi(async () => undefined)(req());
    expect((await empty.json()).data).toBeNull();
  });

  it('passes resolved route params and request context to the handler', async () => {
    const res = await withApi<{ id: string }>(async ({ params, requestId, ip }) => ({
      params,
      requestId,
      ip,
    }))(req(), { params: Promise.resolve({ id: '42' }) });
    const body = await res.json();
    expect(body.data.params).toEqual({ id: '42' });
    expect(body.data.requestId).toBe(res.headers.get('x-request-id'));
    expect(body.data.ip).toBe('unknown');
  });
});

describe('withApi: request id', () => {
  it('echoes a well-formed inbound X-Request-Id', async () => {
    const res = await withApi(async () => 1)(
      req({ headers: { 'x-request-id': 'trace-abc-12345' } }),
    );
    expect(res.headers.get('x-request-id')).toBe('trace-abc-12345');
  });
  it('replaces a malformed one (log-injection safe)', async () => {
    const res = await withApi(async () => 1)(
      req({ headers: { 'x-request-id': 'bad id with spaces' } }),
    );
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('withApi: error mapping (one test per status)', () => {
  const cases: Array<[number, string, () => AppError]> = [
    [400, ERROR_CODES.BAD_REQUEST, () => new BadRequestError()],
    [401, ERROR_CODES.UNAUTHORIZED, () => new UnauthorizedError()],
    [403, ERROR_CODES.FORBIDDEN, () => new ForbiddenError()],
    [404, ERROR_CODES.NOT_FOUND, () => new NotFoundError()],
    [409, ERROR_CODES.CONFLICT, () => new ConflictError()],
    [
      422,
      ERROR_CODES.VALIDATION_FAILED,
      () => new ValidationError('bad', { details: [{ path: 'a' }] }),
    ],
    [429, ERROR_CODES.RATE_LIMITED, () => new TooManyRequestsError(5)],
    [500, ERROR_CODES.INTERNAL_ERROR, () => new InternalError()],
    [503, ERROR_CODES.SERVICE_UNAVAILABLE, () => new ServiceUnavailableError()],
  ];

  it.each(cases)('%i -> envelope with code %s', async (status, code, make) => {
    const res = await withApi(async () => {
      throw make();
    })(req());
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body).toMatchObject({
      success: false,
      data: null,
      error: { code, message: expect.any(String) },
    });
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('429 includes Retry-After', async () => {
    const res = await withApi(async () => {
      throw new TooManyRequestsError(7);
    })(req());
    expect(res.headers.get('retry-after')).toBe('7');
  });

  it('ZodError thrown by a handler becomes 422 with details', async () => {
    const res = await withApi(async () => z.object({ n: z.number() }).parse({ n: 'x' }))(req());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(body.error.details[0].path).toBe('n');
  });

  it('unexpected errors become a generic 500 and never leak internals', async () => {
    const res = await withApi(async () => {
      throw new Error('connect ECONNREFUSED mongodb://user:hunter2@host');
    })(req());
    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    expect(text).toContain(ERROR_CODES.INTERNAL_ERROR);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('ECONNREFUSED');
  });
});

describe('withApi: rate limiting', () => {
  it('blocks after the limit with 429, Retry-After and RateLimit headers', async () => {
    const h = withApi(async () => 'ok', { rateLimit: { limit: 2, windowMs: 60_000 } });
    const first = await h(req());
    expect(first.status).toBe(200);
    expect(first.headers.get('ratelimit-limit')).toBe('2');
    expect(first.headers.get('ratelimit-remaining')).toBe('1');
    expect((await h(req())).status).toBe(200);
    const blocked = await h(req());
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(blocked.headers.get('ratelimit-remaining')).toBe('0');
  });

  it('uses the default rule from config', async () => {
    vi.stubEnv('RATE_LIMIT_LIMIT', '1');
    resetConfigCache();
    const h = withApi(async () => 'ok');
    expect((await h(req())).status).toBe(200);
    expect((await h(req())).status).toBe(429);
  });

  it('rateLimit:false disables it', async () => {
    const h = withApi(async () => 'ok', { rateLimit: false });
    for (let i = 0; i < 5; i++) expect((await h(req())).status).toBe(200);
  });

  it('separates counters per route and per client IP (when proxy is trusted)', async () => {
    vi.stubEnv('TRUST_PROXY', 'true');
    resetConfigCache();
    const h = withApi(async () => 'ok', { rateLimit: { limit: 1, windowMs: 60_000 } });
    const a = { 'x-forwarded-for': '203.0.113.1' };
    const b = { 'x-forwarded-for': '203.0.113.2' };
    expect((await h(req({ headers: a }))).status).toBe(200);
    expect((await h(req({ headers: a }))).status).toBe(429);
    expect((await h(req({ headers: b }))).status).toBe(200);
    expect((await h(req({ headers: a, path: '/api/other' }))).status).toBe(200);
  });

  it('ignores spoofed X-Forwarded-For when the proxy is not trusted', async () => {
    const h = withApi(async () => 'ok', { rateLimit: { limit: 1, windowMs: 60_000 } });
    expect((await h(req({ headers: { 'x-forwarded-for': '1.1.1.1' } }))).status).toBe(200);
    expect((await h(req({ headers: { 'x-forwarded-for': '2.2.2.2' } }))).status).toBe(429);
  });

  it('works with any RateLimiter implementation (Redis-ready)', async () => {
    const seen: string[] = [];
    const fake: RateLimiter = {
      async consume(key, rule) {
        seen.push(key);
        return {
          allowed: false,
          limit: rule.limit,
          remaining: 0,
          resetAt: Date.now() + 3000,
          retryAfterSeconds: 3,
        };
      },
    };
    setRateLimiter(fake);
    const res = await withApi(async () => 'ok')(req());
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('3');
    expect(seen[0]).toContain('GET:/api/test');
  });
});

describe('withApi: CORS allowlist and preflight', () => {
  beforeEach(() => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://app.example.com, http://localhost:3000');
    resetConfigCache();
  });

  it('adds CORS headers only for allowlisted origins', async () => {
    const h = withApi(async () => 'ok');
    const allowed = await h(req({ headers: { origin: 'http://localhost:3000' } }));
    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    const denied = await h(req({ headers: { origin: 'https://evil.example' } }));
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    const none = await h(req());
    expect(none.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('CORS headers are present on error responses too', async () => {
    const res = await withApi(async () => {
      throw new NotFoundError();
    })(req({ headers: { origin: 'https://app.example.com' } }));
    expect(res.status).toBe(404);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
  });

  it('preflight returns 204 with methods/headers for allowed origins only', async () => {
    const options = preflight();
    const ok = await options(
      req({ method: 'OPTIONS', headers: { origin: 'https://app.example.com' } }),
    );
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-methods')).toContain('POST');
    expect(ok.headers.get('access-control-allow-headers')).toContain('Idempotency-Key');
    const bad = await options(
      req({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }),
    );
    expect(bad.status).toBe(204);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects wildcard / malformed origins in config (fail fast)', async () => {
    const { loadApiConfig } = await import('../config');
    const base = { MONGODB_URI: 'mongodb://h/x', JWT_ACCESS_SECRET: 'x'.repeat(40) };
    expect(() => loadApiConfig({ ...base, CORS_ALLOWED_ORIGINS: '*' })).toThrow(
      /CORS_ALLOWED_ORIGINS/,
    );
    expect(() => loadApiConfig({ ...base, CORS_ALLOWED_ORIGINS: 'https://a.com/path' })).toThrow();
    expect(
      loadApiConfig({ ...base, CORS_ALLOWED_ORIGINS: 'https://a.com,https://b.com:8443' })
        .CORS_ALLOWED_ORIGINS,
    ).toEqual(['https://a.com', 'https://b.com:8443']);
  });
});
