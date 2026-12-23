import { describe, expect, it } from 'vitest';
import { MemoryRateLimiter, getRateLimiter, setRateLimiter } from './rate-limit';
import type { RateLimiter } from './rate-limit';
import { clientIp, resolveRequestId } from './request-context';
import { corsHeaders } from './cors';

describe('MemoryRateLimiter', () => {
  const rule = { limit: 3, windowMs: 10_000 };

  it('allows up to the limit, then blocks with retry info', async () => {
    let now = 1_000_000;
    const l = new MemoryRateLimiter({ now: () => now });
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await l.consume('k', rule));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3]?.retryAfterSeconds).toBe(10);
    now += 4000;
    expect((await l.consume('k', rule)).retryAfterSeconds).toBe(6);
  });

  it('resets after the window passes', async () => {
    let now = 0;
    const l = new MemoryRateLimiter({ now: () => now });
    for (let i = 0; i < 4; i++) await l.consume('k', rule);
    expect((await l.consume('k', rule)).allowed).toBe(false);
    now += 10_001;
    const r = await l.consume('k', rule);
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(2);
  });

  it('counts each key separately', async () => {
    const l = new MemoryRateLimiter();
    for (let i = 0; i < 4; i++) await l.consume('a', rule);
    expect((await l.consume('a', rule)).allowed).toBe(false);
    expect((await l.consume('b', rule)).allowed).toBe(true);
  });

  it('is correct under concurrent calls', async () => {
    const l = new MemoryRateLimiter();
    const rs = await Promise.all(Array.from({ length: 10 }, () => l.consume('k', rule)));
    expect(rs.filter((r) => r.allowed)).toHaveLength(3);
  });

  it('keeps memory bounded by pruning expired and then oldest keys', async () => {
    let now = 0;
    const l = new MemoryRateLimiter({ now: () => now, maxKeys: 8 });
    for (let i = 0; i < 8; i++) await l.consume(`old${i}`, rule);
    now += 20_000; // all expired
    await l.consume('fresh', rule);
    expect(l.size).toBeLessThanOrEqual(2);
    // flood with live keys: size must stay under control
    for (let i = 0; i < 100; i++) await l.consume(`live${i}`, { limit: 1, windowMs: 1_000_000 });
    expect(l.size).toBeLessThanOrEqual(9);
  });
});

describe('RateLimiter is swappable (Redis-ready)', () => {
  it('setRateLimiter replaces the implementation', async () => {
    const original = getRateLimiter();
    const calls: string[] = [];
    const fake: RateLimiter = {
      async consume(key, rule) {
        calls.push(key);
        return { allowed: true, limit: rule.limit, remaining: 1, resetAt: 0, retryAfterSeconds: 1 };
      },
    };
    setRateLimiter(fake);
    expect(getRateLimiter()).toBe(fake);
    await getRateLimiter().consume('x', { limit: 1, windowMs: 1 });
    expect(calls).toEqual(['x']);
    setRateLimiter(original);
  });
});

describe('request context helpers', () => {
  it('resolveRequestId keeps well-formed ids and replaces bad ones', () => {
    expect(resolveRequestId('abc-12345_XYZ')).toBe('abc-12345_XYZ');
    expect(resolveRequestId(null)).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('short')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('has spaces and \n newline!!')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('x'.repeat(65))).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('clientIp ignores X-Forwarded-For unless TRUST_PROXY is on', () => {
    const h = new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
    expect(clientIp(h, false)).toBe('unknown');
    expect(clientIp(h, true)).toBe('203.0.113.9');
    expect(clientIp(new Headers({ 'x-real-ip': '198.51.100.7' }), true)).toBe('198.51.100.7');
    expect(clientIp(new Headers(), true)).toBe('unknown');
  });
});

describe('corsHeaders (exact-match allowlist)', () => {
  const allow = ['https://app.example.com'];
  it('allows only exact origins', () => {
    const ok = corsHeaders('https://app.example.com', allow);
    expect(ok['Access-Control-Allow-Origin']).toBe('https://app.example.com');
    expect(ok['Access-Control-Allow-Credentials']).toBe('true');
    expect(ok.Vary).toBe('Origin');
    for (const bad of [
      'https://app.example.com.evil.com',
      'http://app.example.com',
      'https://evil.com',
      'null',
      'https://APP.example.com',
    ]) {
      expect(corsHeaders(bad, allow)['Access-Control-Allow-Origin']).toBeUndefined();
    }
    expect(corsHeaders(null, allow)['Access-Control-Allow-Origin']).toBeUndefined();
    expect(
      corsHeaders('https://app.example.com', [])['Access-Control-Allow-Origin'],
    ).toBeUndefined();
  });
  it('adds method/header lists on preflight only', () => {
    expect(
      corsHeaders('https://app.example.com', allow, { preflight: true })[
        'Access-Control-Allow-Methods'
      ],
    ).toContain('POST');
    expect(
      corsHeaders('https://app.example.com', allow)['Access-Control-Allow-Methods'],
    ).toBeUndefined();
  });
});
