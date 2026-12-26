import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import bn from '../../messages/bn.json';
import en from '../../messages/en.json';

function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[key] = v;
    else Object.assign(out, flatten(v as Record<string, unknown>, key));
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1]).sort();

describe('translation files', () => {
  const e = flatten(en);
  const b = flatten(bn);

  it('English and Bangla have exactly the same keys', () => {
    expect(Object.keys(b).sort()).toEqual(Object.keys(e).sort());
  });

  it('no value is empty', () => {
    for (const [k, v] of [...Object.entries(e), ...Object.entries(b)]) {
      expect(v.trim(), k).not.toBe('');
    }
  });

  it('Bangla keeps the same {placeholders} as English', () => {
    for (const key of Object.keys(e))
      expect(placeholders(b[key] ?? ''), key).toEqual(placeholders(e[key] ?? ''));
  });

  it('every API error code has a message (so users never see a raw server string)', () => {
    for (const code of Object.values(ERROR_CODES)) expect(e[`errors.${code}`], code).toBeTruthy();
  });
});
