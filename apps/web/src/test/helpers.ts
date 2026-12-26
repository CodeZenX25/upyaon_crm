import { vi } from 'vitest';
import type { AuthSession, PublicUser } from '@re-crm/shared';

export const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data, error: null }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const fail = (status: number, code: string, message = 'msg') =>
  new Response(JSON.stringify({ success: false, data: null, error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const makeUser = (over: Partial<PublicUser> = {}): PublicUser => ({
  id: 'a'.repeat(24),
  name: 'Ada Admin',
  email: 'ada@example.com',
  phone: null,
  roles: ['ADMIN'],
  status: 'active',
  teamId: null,
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

export const makeSession = (token = 'tok-1', user = makeUser()): AuthSession => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user,
});

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fetch mock routed by "METHOD /path"; records every call for assertions. */
export function routedFetch(routes: Record<string, Handler | Handler[]>) {
  const queues = new Map<string, Handler[]>();
  for (const [key, h] of Object.entries(routes)) queues.set(key, Array.isArray(h) ? [...h] : [h]);
  const impl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.split('?')[0];
    const key = `${init.method ?? 'GET'} ${path}`;
    const queue = queues.get(key);
    if (!queue || queue.length === 0) throw new Error(`unexpected fetch: ${key}`);
    const handler = (queue.length > 1 ? queue.shift() : queue[0]) as Handler;
    return handler(url, init);
  });
  return impl as typeof impl & typeof fetch;
}

export const authHeader = (init: RequestInit): string | undefined =>
  (init.headers as Record<string, string> | undefined)?.Authorization;
