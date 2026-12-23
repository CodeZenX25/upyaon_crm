import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ZodError } from 'zod';
import { ERROR_CODES } from '@re-crm/shared';
import { resetConfigCache } from '../config';
import { BadRequestError } from './errors';
import { parseBody, parseParams, parseQuery } from './validation';

const post = (body: string, headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', body, headers });

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
});

describe('parseBody', () => {
  const schema = z.object({ name: z.string().min(1), age: z.number().int().optional() });

  it('returns typed data for a valid body', async () => {
    expect(await parseBody(post('{"name":"Rahim","age":30}'), schema)).toEqual({
      name: 'Rahim',
      age: 30,
    });
  });

  it('throws ZodError (-> 422) for schema violations', async () => {
    await expect(parseBody(post('{"name":""}'), schema)).rejects.toBeInstanceOf(ZodError);
    await expect(parseBody(post('{"name":"a","age":1.5}'), schema)).rejects.toBeInstanceOf(
      ZodError,
    );
  });

  it('throws 400 INVALID_JSON for malformed JSON', async () => {
    await expect(parseBody(post('{"name":'), schema)).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.INVALID_JSON,
    });
  });

  it('treats an empty body as {}', async () => {
    await expect(parseBody(post(''), schema)).rejects.toBeInstanceOf(ZodError);
    expect(await parseBody(post(''), z.object({}))).toEqual({});
  });

  it('rejects NoSQL operators before validation', async () => {
    await expect(parseBody(post('{"name":{"$ne":null}}'), z.unknown())).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.NOSQL_OPERATOR_REJECTED,
    });
  });

  it('rejects bodies over MAX_BODY_BYTES, by header and by actual size', async () => {
    vi.stubEnv('MAX_BODY_BYTES', '1024');
    resetConfigCache();
    const big = JSON.stringify({ name: 'x'.repeat(2000) });
    await expect(
      parseBody(post(big, { 'content-length': String(big.length) }), schema),
    ).rejects.toMatchObject({
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    });
    await expect(parseBody(post(big), schema)).rejects.toMatchObject({
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    });
  });
});

describe('parseQuery', () => {
  const schema = z.object({
    q: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    tag: z.union([z.string(), z.array(z.string())]).optional(),
  });

  it('coerces and applies defaults', () => {
    expect(parseQuery(new URL('http://x/?q=flat&limit=5'), schema)).toEqual({
      q: 'flat',
      limit: 5,
    });
    expect(parseQuery(new URLSearchParams(''), schema)).toEqual({ limit: 10 });
  });

  it('accepts a Request and turns repeated keys into arrays', () => {
    const r = new Request('http://x/?tag=a&tag=b&tag=c');
    expect(parseQuery(r, schema).tag).toEqual(['a', 'b', 'c']);
  });

  it('throws ZodError for invalid values', () => {
    expect(() => parseQuery(new URL('http://x/?limit=999'), schema)).toThrow(ZodError);
    expect(() => parseQuery(new URL('http://x/?limit=abc'), schema)).toThrow(ZodError);
  });

  it.each(['?email[$ne]=x', '?filter[$gt]=1', '?a.b=1', '?__proto__=x', '?q[$regex]=.*'])(
    'rejects operator-style key %s',
    (qs) => {
      expect(() => parseQuery(new URL(`http://x/${qs}`), z.unknown())).toThrow(BadRequestError);
    },
  );
});

describe('parseParams', () => {
  const schema = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/) });
  it('validates route params', () => {
    expect(parseParams({ id: 'a'.repeat(24) }, schema)).toEqual({ id: 'a'.repeat(24) });
    expect(() => parseParams({ id: 'nope' }, schema)).toThrow(ZodError);
    expect(() => parseParams(undefined, schema)).toThrow(ZodError);
  });
  it('rejects operator payloads in params', () => {
    expect(() => parseParams({ id: { $ne: '' } }, z.unknown())).toThrow(BadRequestError);
  });
});
