import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { resetConfigCache } from '../../config';
import { ForbiddenError } from '../errors';
import {
  assertTrustedOrigin,
  clearRefreshCookie,
  readCookie,
  readRefreshCookie,
  refreshCookie,
} from './cookies';
import { hashPassword, verifyPassword } from './password';
import { canAccessRecord, recordScope, requirePermission, scopeFilter } from './rbac';
import type { Actor } from './rbac';
import { generateOpaqueToken, hashToken, signAccessToken, verifyAccessToken } from './tokens';

beforeEach(() => resetConfigCache());

describe('password hashing', () => {
  it('uses argon2id and verifies only the right password', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(h).not.toContain('correct horse');
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(h, 'wrong password!!')).toBe(false);
  });
  it('salts: same password hashes differently', async () => {
    expect(await hashPassword('same password 123')).not.toBe(
      await hashPassword('same password 123'),
    );
  });
  it('returns false (never throws) for a missing or malformed hash', async () => {
    expect(await verifyPassword(null, 'anything')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});

describe('access tokens', () => {
  it('round-trips claims and lasts 15 minutes', async () => {
    const { token, expiresIn } = await signAccessToken({ userId: 'u1', sessionId: 's1' });
    expect(expiresIn).toBe(900);
    const claims = await verifyAccessToken(token);
    expect(claims).toMatchObject({ userId: 'u1', sessionId: 's1' });
    const payload = JSON.parse(Buffer.from(token.split('.')[1] as string, 'base64url').toString());
    expect(payload.exp - payload.iat).toBe(900);
    expect(payload).not.toHaveProperty('roles'); // roles come from the DB, not the token
  });

  it('rejects an expired token with TOKEN_EXPIRED', async () => {
    const { token } = await signAccessToken(
      { userId: 'u1', sessionId: 's1' },
      new Date(Date.now() - 20 * 60_000),
    );
    await expect(verifyAccessToken(token)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  });

  it('rejects a tampered payload, a tampered signature, garbage and empty tokens', async () => {
    const { token } = await signAccessToken({ userId: 'u1', sessionId: 's1' });
    const [h, p, s] = token.split('.') as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: 'admin' }),
    ).toString('base64url');
    const flipped = s.slice(0, -2) + (s.endsWith('AA') ? 'BB' : 'AA');
    for (const bad of [`${h}.${forged}.${s}`, `${h}.${p}.${flipped}`, 'garbage', 'a.b.c', '']) {
      await expect(verifyAccessToken(bad)).rejects.toMatchObject({
        status: 401,
        code: ERROR_CODES.TOKEN_INVALID,
      });
    }
  });

  it('rejects alg=none and tokens signed with another key, issuer, audience or type', async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: 'u1',
      sid: 's1',
      iat: now,
      exp: now + 600,
      iss: 're-crm-api',
      aud: 're-crm',
    };
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none', typ: 'at+jwt' })}.${b64(claims)}.`;
    const wrongKey = new TextEncoder().encode('x'.repeat(40));
    const sign = (key: Uint8Array, c: Record<string, unknown>, typ = 'at+jwt') =>
      new SignJWT(c).setProtectedHeader({ alg: 'HS256', typ }).sign(key);
    const goodKey = new TextEncoder().encode(process.env.JWT_ACCESS_SECRET);
    const candidates = [
      none,
      await sign(wrongKey, claims),
      await sign(goodKey, { ...claims, iss: 'evil' }),
      await sign(goodKey, { ...claims, aud: 'other' }),
      await sign(goodKey, claims, 'JWT'), // wrong typ (e.g. a different token type)
      await sign(goodKey, { ...claims, sid: undefined }), // missing session
    ];
    for (const t of candidates)
      await expect(verifyAccessToken(t)).rejects.toMatchObject({ status: 401 });
    // sanity: the same key + claims, correct typ, is accepted
    await expect(verifyAccessToken(await sign(goodKey, claims))).resolves.toBeTruthy();
  });

  it('refuses to start with a short secret', async () => {
    const prev = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = 'too-short';
    resetConfigCache();
    await expect(signAccessToken({ userId: 'u', sessionId: 's' })).rejects.toThrow(
      /JWT_ACCESS_SECRET/,
    );
    process.env.JWT_ACCESS_SECRET = prev;
    resetConfigCache();
  });
});

describe('opaque tokens', () => {
  it('are random, url-safe, long, and hashed deterministically', () => {
    const a = generateOpaqueToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateOpaqueToken());
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a);
  });
});

describe('refresh cookie', () => {
  it('is HttpOnly, Secure, SameSite=Lax and scoped to /api/auth', () => {
    const c = refreshCookie('tok', 2592000);
    expect(c).toContain('refresh_token=tok');
    for (const a of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/api/auth', 'Max-Age=2592000'])
      expect(c).toContain(a);
  });
  it('clearing expires it immediately with the same scope', () => {
    const c = clearRefreshCookie();
    expect(c).toContain('refresh_token=;');
    expect(c).toContain('Max-Age=0');
    expect(c).toContain('Path=/api/auth');
    expect(c).toContain('HttpOnly');
  });
  it('honours SameSite=None, Domain and COOKIE_SECURE=false from config', () => {
    process.env.COOKIE_SAMESITE = 'none';
    process.env.COOKIE_DOMAIN = '.example.com';
    resetConfigCache();
    expect(refreshCookie('t', 10)).toMatch(
      /SameSite=None.*Domain=\.example\.com|Domain=\.example\.com.*SameSite=None/,
    );
    process.env.COOKIE_SECURE = 'false';
    resetConfigCache();
    expect(() => refreshCookie('t', 10)).toThrow(/SameSite=none requires/);
    delete process.env.COOKIE_SAMESITE;
    resetConfigCache();
    expect(refreshCookie('t', 10)).not.toContain('Secure');
    delete process.env.COOKIE_DOMAIN;
    process.env.COOKIE_SECURE = 'true';
    resetConfigCache();
  });
  it('reads a cookie from the header', () => {
    expect(readCookie('a=1; refresh_token=xyz; b=2', 'refresh_token')).toBe('xyz');
    expect(readCookie('a=1', 'refresh_token')).toBeUndefined();
    expect(readCookie(null, 'x')).toBeUndefined();
    expect(readCookie('refresh_token=', 'refresh_token')).toBeUndefined();
    expect(
      readRefreshCookie(new Request('http://x', { headers: { cookie: 'refresh_token=abc' } })),
    ).toBe('abc');
  });
});

describe('assertTrustedOrigin (CSRF)', () => {
  const req = (origin?: string) =>
    new Request('http://x/api/auth/refresh', { method: 'POST', headers: origin ? { origin } : {} });
  it('allows no Origin, the web app origin and allowlisted origins', () => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://admin.example.com';
    resetConfigCache();
    expect(() => assertTrustedOrigin(req())).not.toThrow();
    expect(() => assertTrustedOrigin(req('http://localhost:3000'))).not.toThrow(); // APP_URL
    expect(() => assertTrustedOrigin(req('https://admin.example.com'))).not.toThrow();
    delete process.env.CORS_ALLOWED_ORIGINS;
    resetConfigCache();
  });
  it('rejects any other Origin with 403', () => {
    for (const o of ['https://evil.example', 'null', 'http://localhost:3000.evil.com'])
      expect(() => assertTrustedOrigin(req(o))).toThrow(ForbiddenError);
  });
});

describe('RBAC guard and scope rules', () => {
  const id = '64b000000000000000000001';
  const team = '64b0000000000000000000aa';
  const actor = (roles: Actor['roles'], teamId: string | null = team): Actor => ({
    id,
    roles,
    teamId,
  });

  it('requirePermission throws 403 without the permission and passes with it', () => {
    expect(() => requirePermission(actor(['AGENT']), 'user:create')).toThrow(ForbiddenError);
    expect(() => requirePermission(actor(['ADMIN']), 'user:create')).not.toThrow();
    expect(() => requirePermission(actor([]), 'lead:read')).toThrow(ForbiddenError);
  });

  it('scopeFilter: ADMIN sees all, MANAGER the team (and own), AGENT only own', () => {
    expect(
      scopeFilter(actor(['ADMIN']), { ownerField: 'assignedTo', teamField: 'teamId' }),
    ).toEqual({});
    const mgr = scopeFilter(actor(['SALES_MANAGER']), {
      ownerField: 'assignedTo',
      teamField: 'teamId',
    });
    expect(Object.keys(mgr)).toEqual(['$or']);
    expect(JSON.stringify(mgr)).toContain(team);
    const agent = scopeFilter(actor(['AGENT']), { ownerField: 'assignedTo', teamField: 'teamId' });
    expect(Object.keys(agent)).toEqual(['assignedTo']);
    expect(String(agent.assignedTo)).toBe(id);
  });

  it('a manager without a team degrades to own records', () => {
    const f = scopeFilter(actor(['SALES_MANAGER'], null), { ownerField: 'o', teamField: 't' });
    expect(Object.keys(f)).toEqual(['o']);
  });

  it('canAccessRecord mirrors the filter', () => {
    const rec = { ownerId: 'someone-else', teamId: team };
    expect(canAccessRecord(actor(['ADMIN']), rec)).toBe(true);
    expect(canAccessRecord(actor(['SALES_MANAGER']), rec)).toBe(true);
    expect(canAccessRecord(actor(['SALES_MANAGER']), { ownerId: 'x', teamId: 'other' })).toBe(
      false,
    );
    expect(canAccessRecord(actor(['AGENT']), rec)).toBe(false);
    expect(canAccessRecord(actor(['AGENT']), { ownerId: id })).toBe(true);
    expect(recordScope(actor(['VIEWER']))).toBe('team');
  });
});
