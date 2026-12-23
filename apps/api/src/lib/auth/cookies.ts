import { ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../../config';
import { ForbiddenError } from '../errors';

/** The cookie is only sent to the auth endpoints, never to business endpoints. */
export const REFRESH_COOKIE_PATH = '/api/auth';

const SAMESITE = { lax: 'Lax', strict: 'Strict', none: 'None' } as const;

function attributes(maxAgeSeconds: number): string {
  const c = getConfig();
  const parts = [
    `Path=${REFRESH_COOKIE_PATH}`,
    'HttpOnly',
    `SameSite=${SAMESITE[c.COOKIE_SAMESITE]}`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (c.COOKIE_SECURE) parts.push('Secure');
  if (c.COOKIE_DOMAIN) parts.push(`Domain=${c.COOKIE_DOMAIN}`);
  if (maxAgeSeconds === 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  return parts.join('; ');
}

export function refreshCookie(token: string, maxAgeSeconds: number): string {
  return `${getConfig().REFRESH_COOKIE_NAME}=${token}; ${attributes(maxAgeSeconds)}`;
}

export function clearRefreshCookie(): string {
  return `${getConfig().REFRESH_COOKIE_NAME}=; ${attributes(0)}`;
}

/** Read one cookie from a `Cookie` header. */
export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim() || undefined;
  }
  return undefined;
}

export function readRefreshCookie(req: Request): string | undefined {
  return readCookie(req.headers.get('cookie'), getConfig().REFRESH_COOKIE_NAME);
}

/**
 * CSRF defence for endpoints authenticated by the refresh COOKIE (refresh, logout):
 * if the browser sent an Origin, it must be one we trust (CORS allowlist or the web app's own
 * origin). Requests without Origin (curl, server-to-server) are not browser CSRF vectors.
 * This is in addition to SameSite and to returning tokens only to CORS-allowed origins.
 */
export function assertTrustedOrigin(req: Request): void {
  const origin = req.headers.get('origin');
  if (!origin) return;
  const c = getConfig();
  const trusted = new Set([...c.CORS_ALLOWED_ORIGINS, new URL(c.APP_URL).origin]);
  if (!trusted.has(origin))
    throw new ForbiddenError('Untrusted origin', { code: ERROR_CODES.UNTRUSTED_ORIGIN });
}
