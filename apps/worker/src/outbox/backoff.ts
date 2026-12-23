export interface BackoffOptions {
  baseMs: number;
  capMs: number;
  /** Injectable for tests; returns [0,1). */
  random?: () => number;
}

/**
 * Exponential backoff with "equal jitter": half of the delay is fixed, half is random,
 * so retries spread out (no thundering herd) but never fire immediately.
 * attempt 1 -> ~base, attempt 2 -> ~2*base, ... capped at capMs.
 */
export function computeBackoffMs(attempt: number, opts: BackoffOptions): number {
  const random = opts.random ?? Math.random;
  const exp = Math.min(opts.capMs, opts.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}
