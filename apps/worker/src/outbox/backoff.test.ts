import { describe, expect, it } from 'vitest';
import { computeBackoffMs } from './backoff';

describe('computeBackoffMs', () => {
  const base = { baseMs: 1000, capMs: 60_000 };

  it('grows exponentially (no jitter: random=0 gives the floor, random~1 the ceiling)', () => {
    const lo = (a: number) => computeBackoffMs(a, { ...base, random: () => 0 });
    const hi = (a: number) => computeBackoffMs(a, { ...base, random: () => 0.999999 });
    expect([lo(1), lo(2), lo(3), lo(4)]).toEqual([500, 1000, 2000, 4000]);
    expect([hi(1), hi(2), hi(3), hi(4)]).toEqual([1000, 2000, 4000, 8000]);
  });

  it('is capped', () => {
    expect(computeBackoffMs(30, { ...base, random: () => 0.999999 })).toBeLessThanOrEqual(60_000);
    expect(computeBackoffMs(30, { ...base, random: () => 0 })).toBe(30_000);
  });

  it('never returns an immediate retry and always stays within [exp/2, exp]', () => {
    for (let attempt = 1; attempt <= 12; attempt++) {
      for (let i = 0; i < 50; i++) {
        const exp = Math.min(60_000, 1000 * 2 ** (attempt - 1));
        const v = computeBackoffMs(attempt, base);
        expect(v).toBeGreaterThanOrEqual(Math.floor(exp / 2));
        expect(v).toBeLessThanOrEqual(exp);
      }
    }
  });

  it('treats attempt <= 0 like the first attempt', () => {
    expect(computeBackoffMs(0, { ...base, random: () => 0 })).toBe(500);
  });
});
