import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { authHeader, fail, makeSession, ok, routedFetch } from '../../test/helpers';
import { ApiClient, ApiClientError } from './client';

const Item = z.object({ id: z.string() });

describe('ApiClient', () => {
  it('returns validated data and sends the bearer token', async () => {
    const fetchImpl = routedFetch({ 'GET /api/things': () => ok({ id: '1' }) });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession('tok-A'));
    await expect(client.request('/api/things', { schema: Item })).resolves.toEqual({ id: '1' });
    expect(authHeader(fetchImpl.mock.calls[0]?.[1] as RequestInit)).toBe('Bearer tok-A');
  });

  it('does not send a token when auth is false', async () => {
    const fetchImpl = routedFetch({ 'POST /api/auth/login': () => ok({}) });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession());
    await client.request('/api/auth/login', { method: 'POST', body: { a: 1 }, auth: false });
    expect(authHeader(fetchImpl.mock.calls[0]?.[1] as RequestInit)).toBeUndefined();
  });

  it('normalizes server errors to ApiClientError with code and status', async () => {
    const fetchImpl = routedFetch({ 'GET /api/x': () => fail(403, 'FORBIDDEN', 'nope') });
    const client = new ApiClient({ fetchImpl });
    const err = await client.request('/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('normalizes network failures, non-JSON bodies and contract violations', async () => {
    const net = new ApiClient({ fetchImpl: vi.fn().mockRejectedValue(new TypeError('boom')) });
    await expect(net.request('/api/x')).rejects.toMatchObject({ code: 'NETWORK', status: 0 });

    const html = new ApiClient({
      fetchImpl: vi.fn().mockResolvedValue(new Response('<html>', { status: 502 })),
    });
    await expect(html.request('/api/x')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 502,
    });

    const bad = new ApiClient({ fetchImpl: routedFetch({ 'GET /api/x': () => ok({ id: 5 }) }) });
    await expect(bad.request('/api/x', { schema: Item })).rejects.toMatchObject({
      code: 'UNKNOWN',
    });
  });

  it('on 401 refreshes once, then retries once with the new token', async () => {
    const fetchImpl = routedFetch({
      'GET /api/data': [
        () => fail(401, 'TOKEN_EXPIRED'),
        (_u, init) =>
          authHeader(init) === 'Bearer tok-2' ? ok({ id: 'ok' }) : fail(401, 'TOKEN_INVALID'),
      ],
      'POST /api/auth/refresh': () => ok(makeSession('tok-2')),
    });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession('tok-1'));
    await expect(client.request('/api/data', { schema: Item })).resolves.toEqual({ id: 'ok' });
    const calls = fetchImpl.mock.calls.map(
      (c) => `${(c[1] as RequestInit).method ?? 'GET'} ${String(c[0])}`,
    );
    expect(calls).toEqual(['GET /api/data', 'POST /api/auth/refresh', 'GET /api/data']);
    expect(client.getAccessToken()).toBe('tok-2');
  });

  it('does not loop: a second 401 after a successful refresh is returned to the caller', async () => {
    const fetchImpl = routedFetch({
      'GET /api/data': () => fail(401, 'TOKEN_INVALID'),
      'POST /api/auth/refresh': () => ok(makeSession('tok-2')),
    });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession('tok-1'));
    await expect(client.request('/api/data')).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl.mock.calls.filter((c) => String(c[0]).endsWith('/refresh'))).toHaveLength(1);
  });

  it('concurrent 401s share ONE refresh (rotating tokens would otherwise look like reuse)', async () => {
    let refreshes = 0;
    const fetchImpl = routedFetch({
      'GET /api/a': [() => fail(401, 'TOKEN_EXPIRED'), () => ok({ id: 'a' })],
      'GET /api/b': [() => fail(401, 'TOKEN_EXPIRED'), () => ok({ id: 'b' })],
      'POST /api/auth/refresh': async () => {
        refreshes += 1;
        await new Promise((r) => setTimeout(r, 10));
        return ok(makeSession('tok-2'));
      },
    });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession('tok-1'));
    const [a, b] = await Promise.all([client.request('/api/a'), client.request('/api/b')]);
    expect(a).toEqual({ id: 'a' });
    expect(b).toEqual({ id: 'b' });
    expect(refreshes).toBe(1);
  });

  it('refresh failure clears the session, notifies subscribers with null and rejects', async () => {
    const fetchImpl = routedFetch({
      'GET /api/data': () => fail(401, 'TOKEN_EXPIRED'),
      'POST /api/auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
    });
    const client = new ApiClient({ fetchImpl });
    const seen: Array<string | null> = [];
    client.subscribe((s) => seen.push(s?.accessToken ?? null));
    client.setSession(makeSession('tok-1'));
    await expect(client.request('/api/data')).rejects.toMatchObject({
      code: 'REFRESH_TOKEN_INVALID',
    });
    expect(client.getAccessToken()).toBeNull();
    expect(seen).toEqual(['tok-1', null]);
  });

  it('a network failure during refresh keeps the session (no logout on a blip)', async () => {
    const fetchImpl = routedFetch({
      'GET /api/data': () => fail(401, 'TOKEN_EXPIRED'),
      'POST /api/auth/refresh': () => {
        throw new TypeError('offline');
      },
    });
    const client = new ApiClient({ fetchImpl });
    client.setSession(makeSession('tok-1'));
    await expect(client.request('/api/data')).rejects.toMatchObject({ code: 'NETWORK' });
    expect(client.getAccessToken()).toBe('tok-1');
  });

  it('never refreshes for requests made with auth: false (e.g. wrong password on login)', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/login': () => fail(401, 'INVALID_CREDENTIALS'),
    });
    const client = new ApiClient({ fetchImpl });
    await expect(
      client.request('/api/auth/login', { method: 'POST', body: {}, auth: false }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('serializes query params and skips empty ones', async () => {
    const fetchImpl = routedFetch({ 'GET /api/users': () => ok({}) });
    const client = new ApiClient({ fetchImpl });
    await client.request('/api/users', {
      query: { page: 2, sort: '', 'filter[status]': 'active' },
    });
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      '/api/users?page=2&filter%5Bstatus%5D=active',
    );
  });
});

describe('ApiClient raw bodies', () => {
  it('sends a raw text body with its content type instead of JSON', async () => {
    const fetchImpl = routedFetch({ 'POST /api/up': () => ok({}) });
    const client = new ApiClient({ fetchImpl });
    await client.request('/api/up', {
      method: 'POST',
      rawBody: 'a,b\n1,2',
      contentType: 'text/csv',
    });
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.body).toBe('a,b\n1,2');
    expect(new Headers(init.headers).get('content-type')).toBe('text/csv');
  });
});
