import { getConfig } from '../../config';
import type { RateLimitRule } from '../rate-limit';

/** Stricter per-IP rule for auth endpoints (read lazily so config errors surface per request). */
export const authRateLimit = (): RateLimitRule => ({
  limit: getConfig().AUTH_RATE_LIMIT_LIMIT,
  windowMs: getConfig().AUTH_RATE_LIMIT_WINDOW_MS,
});
