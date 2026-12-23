import { ERROR_CODES } from '@re-crm/shared';
import { BadRequestError } from './errors';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 12;
const MAX_KEYS = 5000;

function reject(reason: string): never {
  // Never echo the offending key/value back: just say that input was rejected.
  throw new BadRequestError('Request contains disallowed characters or operators', {
    code: ERROR_CODES.NOSQL_OPERATOR_REJECTED,
    details: { reason },
  });
}

/** Check a single key (object key or query-string key like `filter[$ne]`). */
export function assertSafeKey(key: string): void {
  if (key.includes('$')) reject('operator_key');
  if (key.includes('.')) reject('dotted_key');
  if (key.includes('\0')) reject('null_byte');
  if (FORBIDDEN_KEYS.has(key)) reject('forbidden_key');
}

/**
 * Reject NoSQL injection: any object key starting with / containing `$` (e.g. `$ne`,
 * `$where`, `$regex`), dotted keys (`a.b` path injection), prototype-pollution keys,
 * null bytes, and absurdly deep or large structures. Values (strings) are fine: they are
 * only dangerous as keys, and Mongoose casts them to schema types.
 * Returns the same value so it can be used inline.
 */
export function assertNoOperators<T>(input: T): T {
  let keys = 0;
  const walk = (value: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) reject('too_deep');
    if (Array.isArray(value)) {
      if (value.length > MAX_KEYS) reject('too_large');
      for (const v of value) walk(v, depth + 1);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const k of Object.keys(value)) {
        if (++keys > MAX_KEYS) reject('too_large');
        assertSafeKey(k);
        walk((value as Record<string, unknown>)[k], depth + 1);
      }
    }
  };
  walk(input, 0);
  return input;
}
