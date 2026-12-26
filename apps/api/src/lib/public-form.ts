import { ERROR_CODES, FORM_KEY_PATTERN, normalizeOrigin } from '@re-crm/shared';
import { getConfig } from '../config';
import { BadRequestError, ForbiddenError, NotFoundError, TooManyRequestsError } from './errors';
import { getRateLimiter } from './rate-limit';
import { readLimitedText } from './read-text';
import { findFormByKey } from '../services/lead-form.service';

/** The page that made the request: `Origin`, or the origin of `Referer` when a browser omits it. */
export function requestOrigin(req: Request): string | null {
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null') return normalizeOrigin(origin);
  const referer = req.headers.get('referer');
  return referer ? normalizeOrigin(referer) : null;
}

/** CORS headers for ONE allowed origin. No credentials: public forms never use cookies. */
export function formCorsHeaders(origin: string, preflight = false): Record<string, string> {
  const h: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Expose-Headers': 'X-Request-Id,RateLimit-Limit,RateLimit-Remaining,Retry-After',
  };
  if (preflight) {
    h['Access-Control-Allow-Methods'] = 'GET,POST,OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type,Idempotency-Key';
    h['Access-Control-Max-Age'] = '600';
  }
  return h;
}

type FoundForm = NonNullable<Awaited<ReturnType<typeof findFormByKey>>>;

/**
 * Look the form up and check the caller's origin against its allowlist. Throws 404 for an unknown
 * or deleted form, 403 ORIGIN_NOT_ALLOWED for a page that is not on the list, 403 FORM_PAUSED.
 */
export async function loadFormForOrigin(
  req: Request,
  formKey: string,
): Promise<{ form: FoundForm; origin: string; cors: Record<string, string> }> {
  if (!FORM_KEY_PATTERN.test(formKey)) throw new NotFoundError('Form not found');
  const form = await findFormByKey(formKey);
  if (!form) throw new NotFoundError('Form not found');
  const origin = requestOrigin(req);
  if (!origin || !form.allowedOrigins.includes(origin))
    throw new ForbiddenError('This page is not allowed to use this form', {
      code: ERROR_CODES.ORIGIN_NOT_ALLOWED,
    });
  const cors = formCorsHeaders(origin);
  if (form.status !== 'active')
    throw new ForbiddenError('This form is not accepting submissions', {
      code: ERROR_CODES.FORM_PAUSED,
      headers: cors,
    });
  return { form, origin, cors };
}

/** Per IP and form, then per form for everybody. Both throw 429 with CORS headers attached. */
export async function consumePublicFormLimits(
  formKey: string,
  ip: string,
  cors: Record<string, string>,
): Promise<void> {
  const c = getConfig();
  const limiter = getRateLimiter();
  const perIp = await limiter.consume(`pubform:${formKey}:${ip}`, {
    limit: c.PUBLIC_FORM_RATE_LIMIT_LIMIT,
    windowMs: c.PUBLIC_FORM_RATE_LIMIT_WINDOW_MS,
  });
  if (!perIp.allowed)
    throw new TooManyRequestsError(perIp.retryAfterSeconds, undefined, { headers: cors });
  const all = await limiter.consume(`pubform:${formKey}:*`, {
    limit: c.PUBLIC_FORM_GLOBAL_LIMIT,
    windowMs: c.PUBLIC_FORM_RATE_LIMIT_WINDOW_MS,
  });
  if (!all.allowed)
    throw new TooManyRequestsError(all.retryAfterSeconds, undefined, { headers: cors });
}

/** JSON object or an urlencoded form, size capped. Never builds an object with a prototype. */
export async function readPublicBody(req: Request): Promise<Record<string, unknown>> {
  const text = await readLimitedText(req, getConfig().PUBLIC_FORM_MAX_BODY_BYTES, [
    'application/json',
    'application/x-www-form-urlencoded',
  ]);
  const type = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (type === 'application/json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new BadRequestError('Body is not valid JSON', { code: ERROR_CODES.INVALID_JSON });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new BadRequestError('Body must be a JSON object', { code: ERROR_CODES.INVALID_JSON });
    for (const [k, v] of Object.entries(parsed)) out[k] = v;
    return out;
  }
  for (const [k, v] of new URLSearchParams(text)) if (!(k in out)) out[k] = v;
  return out;
}
