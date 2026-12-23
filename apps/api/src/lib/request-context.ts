import { randomUUID } from 'node:crypto';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

/** Reuse a well-formed inbound X-Request-Id (for tracing across services), else generate one. */
export function resolveRequestId(header: string | null): string {
  return header && REQUEST_ID_PATTERN.test(header) ? header : randomUUID();
}

/**
 * Client IP. Only trusts X-Forwarded-For when TRUST_PROXY=true (otherwise the header
 * is client-controlled and would let attackers dodge rate limits).
 */
export function clientIp(headers: Headers, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (xff) return xff;
    const real = headers.get('x-real-ip')?.trim();
    if (real) return real;
  }
  return 'unknown';
}
