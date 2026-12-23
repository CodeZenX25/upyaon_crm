import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { BadRequestError } from './errors';
import { assertNoOperators, assertSafeKey } from './sanitize';

/** Payloads as they arrive from JSON.parse (note: own "__proto__" keys are preserved). */
const attacks: Array<[string, string]> = [
  ['login bypass with $ne', '{"email":"admin@x.com","password":{"$ne":null}}'],
  ['$gt empty string', '{"password":{"$gt":""}}'],
  ['$where JavaScript execution', '{"$where":"sleep(5000) || true"}'],
  ['$regex match everything', '{"email":{"$regex":".*"}}'],
  ['$or at top level', '{"$or":[{"role":"admin"},{"a":1}]}'],
  ['$expr', '{"$expr":{"$gt":["$a","$b"]}}'],
  [
    '$function server-side JS',
    '{"$function":{"body":"function(){return true}","args":[],"lang":"js"}}',
  ],
  ['$in list', '{"role":{"$in":["admin","owner"]}}'],
  ['operator nested in array', '{"filters":[{"status":{"$ne":"closed"}}]}'],
  ['operator deep in object', '{"a":{"b":{"c":{"$exists":true}}}}'],
  ['$$ROOT variable', '{"x":{"$$ROOT":1}}'],
  ['dotted key path injection', '{"profile.role":"admin"}'],
  ['prototype pollution __proto__', '{"__proto__":{"isAdmin":true}}'],
  ['prototype pollution constructor', '{"constructor":{"prototype":{"isAdmin":true}}}'],
  ['null byte in key', '{"na\\u0000me":"x"}'],
  ['$ inside key name', '{"a$b":1}'],
];

describe('assertNoOperators: NoSQL injection payloads are rejected', () => {
  it('has at least 10 attack payloads', () => {
    expect(attacks.length).toBeGreaterThanOrEqual(10);
  });

  it.each(attacks)('rejects: %s', (_name, json) => {
    const payload: unknown = JSON.parse(json);
    try {
      assertNoOperators(payload);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as BadRequestError).status).toBe(400);
      expect((err as BadRequestError).code).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
      // The offending key is never echoed back.
      expect(JSON.stringify((err as BadRequestError).details)).not.toMatch(/\$|\./);
    }
  });

  it('rejects structures that are too deep', () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 30; i++) deep = { n: deep };
    expect(() => assertNoOperators(deep)).toThrow(BadRequestError);
  });

  it('rejects absurdly large payloads', () => {
    const big = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`k${i}`, i]));
    expect(() => assertNoOperators(big)).toThrow(BadRequestError);
    expect(() => assertNoOperators(new Array(6000).fill(0))).toThrow(BadRequestError);
  });
});

describe('assertNoOperators: legitimate input passes', () => {
  it.each([
    ['plain object', { name: 'Rahim', budget: 5_000_000, tags: ['a', 'b'] }],
    ['null / primitives', { a: null, b: true, c: 1.5, d: 'x' }],
    [
      'string VALUES containing $ and dots are fine',
      { note: 'price is $500.00 e.g. a.b', q: '$ne' },
    ],
    ['nested arrays of objects', { items: [{ id: 1 }, { id: 2, meta: { ok: true } }] }],
    ['empty object and array', { a: {}, b: [] }],
    ['top-level array', [1, 2, { a: 3 }]],
    ['a string', 'hello'],
    ['undefined', undefined],
  ])('%s', (_name, value) => {
    expect(assertNoOperators(value)).toBe(value);
  });
});

describe('assertSafeKey', () => {
  it('accepts normal keys and rejects unsafe ones', () => {
    expect(() => assertSafeKey('createdAt')).not.toThrow();
    for (const bad of ['$ne', 'a.b', '__proto__', 'constructor', 'prototype', 'x\0y']) {
      expect(() => assertSafeKey(bad)).toThrow(BadRequestError);
    }
  });
});
