import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { ok } from '@re-crm/shared';
import { getConfig } from '../config';
import { corsHeaders } from './cors';
import { errorToBody, toAppError } from './error-mapper';
import { TooManyRequestsError } from './errors';
import { requestLogger, safeErrorFields } from './logger';
import type { Logger } from './logger';
import { getRateLimiter } from './rate-limit';
import type { RateLimitResult, RateLimitRule } from './rate-limit';
import { clientIp, resolveRequestId } from './request-context';
import { API_SECURITY_HEADERS } from './security-headers';

export interface ApiContext<P> {
  req: NextRequest;
  params: P;
  requestId: string;
  ip: string;
  log: Logger;
}

/** Return `reply(data, { status: 201 })` from a handler to control status/headers. */
export class ApiReply<T> {
  constructor(
    readonly data: T,
    readonly status = 200,
    readonly headers: Record<string, string> = {},
  ) {}
}
export const reply = <T>(
  data: T,
  init: { status?: number; headers?: Record<string, string> } = {},
) => new ApiReply(data, init.status ?? 200, init.headers ?? {});

export interface ApiOptions {
  /** Override the default per-IP rule, or `false` to skip rate limiting (e.g. health checks). */
  rateLimit?: RateLimitRule | false | (() => RateLimitRule);
  /** Namespace so different routes get separate counters. Defaults to method + path. */
  rateLimitKey?: string;
}

type RouteContext<P> = { params?: Promise<P> | P };

/**
 * Wrap a route handler:
 *   request id + request-scoped logger -> rate limit -> handler -> standard envelope,
 *   errors mapped to { success:false, error:{ code, message, details } }, plus CORS,
 *   security headers and RateLimit-* headers on every response.
 */
export function withApi<P = Record<string, string | string[]>>(
  handler: (ctx: ApiContext<P>) => Promise<unknown>,
  options: ApiOptions = {},
): (req: NextRequest, routeCtx?: RouteContext<P>) => Promise<NextResponse> {
  return async (req, routeCtx) => {
    const started = Date.now();
    const config = getConfig();
    const requestId = resolveRequestId(req.headers.get('x-request-id'));
    const ip = clientIp(req.headers, config.TRUST_PROXY);
    const log = requestLogger(requestId, { method: req.method, path: new URL(req.url).pathname });

    const headers: Record<string, string> = {
      ...API_SECURITY_HEADERS,
      ...corsHeaders(req.headers.get('origin'), config.CORS_ALLOWED_ORIGINS),
      'X-Request-Id': requestId,
    };
    let status = 200;
    let body: unknown;

    try {
      const configured = options.rateLimit;
      const rule: RateLimitRule | false =
        typeof configured === 'function'
          ? configured()
          : (configured ?? {
              limit: config.RATE_LIMIT_LIMIT,
              windowMs: config.RATE_LIMIT_WINDOW_MS,
            });
      if (rule) {
        const key = `${options.rateLimitKey ?? `${req.method}:${new URL(req.url).pathname}`}:${ip}`;
        const result = await getRateLimiter().consume(key, rule);
        Object.assign(headers, rateLimitHeaders(result));
        if (!result.allowed) throw new TooManyRequestsError(result.retryAfterSeconds);
      }

      const params = (await routeCtx?.params) ?? ({} as P);
      const out = await handler({ req, params, requestId, ip, log });
      if (out instanceof ApiReply) {
        status = out.status;
        Object.assign(headers, out.headers);
        body = ok(out.data);
      } else {
        body = ok(out ?? null);
      }
    } catch (err) {
      const { appError, unexpected } = toAppError(err);
      status = appError.status;
      Object.assign(headers, appError.headers);
      body = errorToBody(appError);
      if (unexpected)
        log.error(
          { ...safeErrorFields(appError.cause ?? appError), code: appError.code },
          'request failed',
        );
      else log.info({ status, code: appError.code }, 'request rejected');
    }

    log.info({ status, durationMs: Date.now() - started }, 'request completed');
    return NextResponse.json(body, { status, headers });
  };
}

function rateLimitHeaders(r: RateLimitResult): Record<string, string> {
  return {
    'RateLimit-Limit': String(r.limit),
    'RateLimit-Remaining': String(r.remaining),
    'RateLimit-Reset': String(Math.ceil((r.resetAt - Date.now()) / 1000)),
  };
}

/** `export const OPTIONS = preflight();` in any route that browsers may call cross-origin. */
export function preflight(): (req: NextRequest) => Promise<NextResponse> {
  return async (req) => {
    const config = getConfig();
    const headers = {
      ...API_SECURITY_HEADERS,
      ...corsHeaders(req.headers.get('origin'), config.CORS_ALLOWED_ORIGINS, { preflight: true }),
    };
    return new NextResponse(null, { status: 204, headers });
  };
}
