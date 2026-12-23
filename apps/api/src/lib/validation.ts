import type { z } from 'zod';
import { ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../config';
import { BadRequestError } from './errors';
import { assertNoOperators, assertSafeKey } from './sanitize';

/** Read + parse a JSON body (size-limited, operator-sanitized) and validate it with zod. */
export async function parseBody<S extends z.ZodType>(
  req: Request,
  schema: S,
): Promise<z.output<S>> {
  const max = getConfig().MAX_BODY_BYTES;
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > max) throw tooLarge();

  const text = await req.text();
  if (Buffer.byteLength(text) > max) throw tooLarge();

  let json: unknown;
  try {
    json = text.length === 0 ? {} : JSON.parse(text);
  } catch {
    throw new BadRequestError('Request body is not valid JSON', { code: ERROR_CODES.INVALID_JSON });
  }
  return schema.parse(assertNoOperators(json));
}

function tooLarge(): BadRequestError {
  return new BadRequestError('Request body is too large', { code: ERROR_CODES.PAYLOAD_TOO_LARGE });
}

/**
 * Query string -> plain object, then validate. Repeated keys become arrays
 * (`?a=1&a=2` -> { a: ['1','2'] }); a single key stays a string. Keys such as
 * `email[$ne]` are rejected before validation.
 */
export function parseQuery<S extends z.ZodType>(
  source: URL | URLSearchParams | Request,
  schema: S,
): z.output<S> {
  const params =
    source instanceof URLSearchParams
      ? source
      : source instanceof URL
        ? source.searchParams
        : new URL(source.url).searchParams;
  return schema.parse(searchParamsToObject(params));
}

export function searchParamsToObject(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null) as Record<
    string,
    string | string[]
  >;
  for (const [key, value] of params) {
    assertSafeKey(key.replace(/[[\]]/g, ''));
    const existing = out[key];
    if (existing === undefined) out[key] = value;
    else out[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return out;
}

/** Validate route params (`/leads/[id]`). */
export function parseParams<S extends z.ZodType>(params: unknown, schema: S): z.output<S> {
  return schema.parse(assertNoOperators(params ?? {}));
}
