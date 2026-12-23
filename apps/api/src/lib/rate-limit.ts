export interface RateLimitRule {
  /** Max requests per window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Epoch ms when the window resets. */
  resetAt: number;
  retryAfterSeconds: number;
}

/**
 * Rate limiter contract. The in-memory implementation is per-process; for multiple
 * instances implement this interface with Redis (INCR + PEXPIRE) and call `setRateLimiter`.
 */
export interface RateLimiter {
  consume(key: string, rule: RateLimitRule): Promise<RateLimitResult>;
}

interface Entry {
  count: number;
  resetAt: number;
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly opts: { now?: () => number; maxKeys?: number } = {}) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  async consume(key: string, rule: RateLimitRule): Promise<RateLimitResult> {
    const now = this.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      this.prune(now);
      entry = { count: 0, resetAt: now + rule.windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    const allowed = entry.count <= rule.limit;
    return {
      allowed,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - entry.count),
      resetAt: entry.resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  /** Drop expired entries so memory stays bounded. */
  private prune(now: number): void {
    const max = this.opts.maxKeys ?? 10_000;
    if (this.entries.size < max) return;
    for (const [k, v] of this.entries) if (v.resetAt <= now) this.entries.delete(k);
    // Still full of live keys (attack): drop the oldest quarter.
    if (this.entries.size >= max) {
      let toDrop = Math.ceil(max / 4);
      for (const k of this.entries.keys()) {
        this.entries.delete(k);
        if (--toDrop <= 0) break;
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

let limiter: RateLimiter = new MemoryRateLimiter();
export const getRateLimiter = (): RateLimiter => limiter;
export const setRateLimiter = (l: RateLimiter): void => {
  limiter = l;
};
