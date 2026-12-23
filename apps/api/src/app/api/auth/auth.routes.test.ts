import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { MemoryEmailProvider, setEmailProvider } from '../../../email/provider';
import { signAccessToken } from '../../../lib/auth/tokens';
import { logger, setLogSink } from '../../../lib/logger';
import { MemoryRateLimiter, setRateLimiter } from '../../../lib/rate-limit';
import { AuditLogModel } from '../../../models/audit-log.model';
import { RefreshTokenModel } from '../../../models/refresh-token.model';
import { UserModel } from '../../../models/user.model';
import { PASSWORD, clearAuthData, initModels, makeUser } from '../../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../../test/db';
import { POST as changePasswordPOST } from './change-password/route';
import { POST as forgotPOST } from './forgot-password/route';
import { POST as loginPOST, OPTIONS as loginOPTIONS } from './login/route';
import { POST as logoutPOST } from './logout/route';
import { POST as logoutAllPOST } from './logout-all/route';
import { GET as mePOST } from './me/route';
import { POST as refreshPOST } from './refresh/route';
import { POST as resetPOST } from './reset-password/route';

type Handler = (req: NextRequest) => Promise<Response>;
interface Call {
  body?: unknown;
  rawBody?: string;
  token?: string;
  cookie?: string;
  origin?: string;
  method?: string;
}
const call = (handler: Handler, path: string, c: Call = {}) =>
  handler(
    new NextRequest(`http://localhost${path}`, {
      method: c.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'vitest-browser',
        ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
        ...(c.cookie ? { cookie: `refresh_token=${c.cookie}` } : {}),
        ...(c.origin ? { origin: c.origin } : {}),
      },
      body: c.method === 'GET' ? undefined : (c.rawBody ?? JSON.stringify(c.body ?? {})),
    }),
  );
interface Json {
  success: boolean;
  data: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  error: { code: string; message: string };
}
const json = async (res: Response) => (await res.json()) as Json;
const cookieValue = (res: Response) =>
  /refresh_token=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];

const mail = new MemoryEmailProvider();
const logs: string[] = [];
const prevLevel = logger.level;

beforeAll(async () => {
  await openTestDb();
  await initModels();
  setEmailProvider(mail);
  logger.level = 'trace';
  setLogSink((line) => void logs.push(line));
});
afterAll(async () => {
  setLogSink(undefined);
  logger.level = prevLevel;
  setEmailProvider(undefined);
  await closeTestDb();
});
beforeEach(async () => {
  await clearAuthData();
  mail.sent.length = 0;
  setRateLimiter(new MemoryRateLimiter());
});

const loginAs = async (email: string, password = PASSWORD) => {
  const res = await call(loginPOST, '/api/auth/login', { body: { email, password } });
  return { res, body: await json(res), refresh: cookieValue(res) };
};

describe('POST /api/auth/login', () => {
  it('returns the envelope, an access token in the body and the refresh token ONLY in an httpOnly cookie', async () => {
    await makeUser({ email: 'ali@example.com', roles: ['AGENT'] });
    const { res, body, refresh } = await loginAs('ali@example.com');
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, error: null });
    expect(body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    expect(body.data.accessToken.split('.')).toHaveLength(3);
    expect(body.data.user).toMatchObject({ email: 'ali@example.com', roles: ['AGENT'] });
    // refresh token must not be readable by JavaScript
    expect(refresh).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain(refresh as string);
    const cookie = res.headers.get('set-cookie') as string;
    for (const a of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/api/auth', 'Max-Age='])
      expect(cookie).toContain(a);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('never returns the password hash or lock state', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { body } = await loginAs('ali@example.com');
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|argon2|failedLoginCount|lockedUntil/);
  });

  it('401 with a generic error for wrong password and unknown email; no cookie set', async () => {
    await makeUser({ email: 'ali@example.com' });
    for (const email of ['ali@example.com', 'ghost@example.com']) {
      const { res, body } = await loginAs(email, 'definitely-wrong-1');
      expect(res.status).toBe(401);
      expect(body.error).toMatchObject({
        code: ERROR_CODES.INVALID_CREDENTIALS,
        message: 'Invalid email or password',
      });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('422 for invalid input, 400 for bad JSON and for NoSQL operator payloads', async () => {
    const bad = await call(loginPOST, '/api/auth/login', { body: { email: 'nope', password: '' } });
    expect(bad.status).toBe(422);
    const notJson = await call(loginPOST, '/api/auth/login', { rawBody: '{oops' });
    expect(notJson.status).toBe(400);
    const inject = await call(loginPOST, '/api/auth/login', {
      body: { email: { $ne: null }, password: { $ne: null } },
    });
    expect(inject.status).toBe(400);
    expect((await json(inject)).error.code).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
  });

  it('locks after 5 failures with 429 + Retry-After, even for the correct password', async () => {
    await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 4; i++)
      expect((await loginAs('ali@example.com', 'bad-bad-bad-1')).res.status).toBe(401);
    const fifth = await loginAs('ali@example.com', 'bad-bad-bad-1');
    expect(fifth.res.status).toBe(429);
    expect(fifth.body.error.code).toBe(ERROR_CODES.ACCOUNT_LOCKED);
    const locked = await loginAs('ali@example.com');
    expect(locked.res.status).toBe(429);
    expect(Number(locked.res.headers.get('retry-after'))).toBeGreaterThan(14 * 60);
    expect(locked.refresh).toBeUndefined();
  });

  it('is rate limited per IP: the 11th request in a minute gets 429 RATE_LIMITED', async () => {
    let last: Response | undefined;
    for (let i = 0; i < 11; i++)
      last = await call(loginPOST, '/api/auth/login', {
        body: { email: 'ghost@example.com', password: 'whatever-123' },
      });
    expect(last?.status).toBe(429);
    expect((await json(last as Response)).error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(last?.headers.get('retry-after')).toBeTruthy();
  });

  it('answers CORS for an allowlisted web origin only (credentials allowed), never a wildcard', async () => {
    process.env.CORS_ALLOWED_ORIGINS = 'http://localhost:3000';
    const { resetConfigCache } = await import('../../../config');
    resetConfigCache();
    const pre = await loginOPTIONS(
      new NextRequest('http://localhost/api/auth/login', {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      }),
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(pre.headers.get('access-control-allow-credentials')).toBe('true');
    expect(pre.headers.get('access-control-allow-headers')).toContain('Authorization');
    const evil = await loginOPTIONS(
      new NextRequest('http://localhost/api/auth/login', {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example' },
      }),
    );
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    delete process.env.CORS_ALLOWED_ORIGINS;
    resetConfigCache();
  });
});

describe('GET /api/auth/me and access-token verification', () => {
  const me = (token?: string) => call(mePOST, '/api/auth/me', { method: 'GET', token });

  it('401 without a token, with garbage, and with a non-Bearer scheme', async () => {
    expect((await me()).status).toBe(401);
    expect((await me('garbage')).status).toBe(401);
    const basic = await mePOST(
      new NextRequest('http://localhost/api/auth/me', { headers: { authorization: 'Basic abc' } }),
    );
    expect(basic.status).toBe(401);
  });

  it('200 with a valid token: profile + permissions + scope', async () => {
    await makeUser({ email: 'ali@example.com', roles: ['AGENT'] });
    const { body } = await loginAs('ali@example.com');
    const res = await me(body.data.accessToken);
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data.user.email).toBe('ali@example.com');
    expect(data.scope).toBe('own');
    expect(data.permissions).toContain('lead:read');
    expect(data.permissions).not.toContain('user:create');
  });

  it('401 TOKEN_INVALID for a tampered token, TOKEN_EXPIRED for an expired one', async () => {
    const u = await makeUser({});
    const good = (await signAccessToken({ userId: String(u._id), sessionId: 's' })).token;
    const parts = good.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${(parts[2] as string).slice(0, -3)}AAA`;
    const r1 = await me(tampered);
    expect(r1.status).toBe(401);
    expect((await json(r1)).error.code).toBe(ERROR_CODES.TOKEN_INVALID);
    const old = (
      await signAccessToken(
        { userId: String(u._id), sessionId: 's' },
        new Date(Date.now() - 16 * 60_000),
      )
    ).token;
    const r2 = await me(old);
    expect(r2.status).toBe(401);
    expect((await json(r2)).error.code).toBe(ERROR_CODES.TOKEN_EXPIRED);
  });

  it('a deactivated user is rejected immediately, not after the token expires', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    const { body } = await loginAs('ali@example.com');
    await UserModel.updateOne({ _id: u._id }, { $set: { status: 'inactive' } });
    expect((await me(body.data.accessToken)).status).toBe(401);
  });

  it('a token issued before a password change stops working', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    const before = (
      await signAccessToken(
        { userId: String(u._id), sessionId: 's' },
        new Date(Date.now() - 60_000),
      )
    ).token;
    expect((await me(before)).status).toBe(200);
    await UserModel.updateOne({ _id: u._id }, { $set: { passwordChangedAt: new Date() } });
    expect((await me(before)).status).toBe(401);
  });
});

describe('refresh / logout over HTTP', () => {
  it('rotates via the cookie and returns a new cookie', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { refresh } = await loginAs('ali@example.com');
    const res = await call(refreshPOST, '/api/auth/refresh', { cookie: refresh });
    expect(res.status).toBe(200);
    expect((await json(res)).data.accessToken).toBeTruthy();
    expect(cookieValue(res)).toBeTruthy();
    expect(cookieValue(res)).not.toBe(refresh);
  });

  it('401 without a cookie; the failure clears the cookie', async () => {
    const res = await call(refreshPOST, '/api/auth/refresh');
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe(ERROR_CODES.REFRESH_TOKEN_INVALID);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('replaying an old refresh token is rejected and kills the whole family', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { refresh: r1 } = await loginAs('ali@example.com');
    const second = await call(refreshPOST, '/api/auth/refresh', { cookie: r1 });
    const r2 = cookieValue(second);
    const replay = await call(refreshPOST, '/api/auth/refresh', { cookie: r1 });
    expect(replay.status).toBe(401);
    const afterReplay = await call(refreshPOST, '/api/auth/refresh', { cookie: r2 });
    expect(afterReplay.status).toBe(401);
    expect(await RefreshTokenModel.countDocuments({ revokedAt: null })).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'auth.refresh_reuse_detected' })).toBe(1);
  });

  it('CSRF: a browser request from an untrusted Origin is refused (403) before touching the token', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { refresh } = await loginAs('ali@example.com');
    for (const handler of [refreshPOST, logoutPOST]) {
      const res = await call(handler, '/api/auth/x', {
        cookie: refresh,
        origin: 'https://evil.example',
      });
      expect(res.status).toBe(403);
      expect((await json(res)).error.code).toBe(ERROR_CODES.UNTRUSTED_ORIGIN);
    }
    // the session is untouched, and a trusted origin still works
    const ok = await call(refreshPOST, '/api/auth/refresh', {
      cookie: refresh,
      origin: 'http://localhost:3000',
    });
    expect(ok.status).toBe(200);
  });

  it('logout clears the cookie and invalidates the session; logout-all needs authentication', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { body, refresh } = await loginAs('ali@example.com');
    const out = await call(logoutPOST, '/api/auth/logout', { cookie: refresh });
    expect(out.status).toBe(200);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await call(refreshPOST, '/api/auth/refresh', { cookie: refresh })).status).toBe(401);

    expect((await call(logoutAllPOST, '/api/auth/logout-all')).status).toBe(401);
    const second = await loginAs('ali@example.com');
    const all = await call(logoutAllPOST, '/api/auth/logout-all', {
      token: second.body.data.accessToken,
    });
    expect(all.status).toBe(200);
    expect((await call(refreshPOST, '/api/auth/refresh', { cookie: second.refresh })).status).toBe(
      401,
    );
    expect(body.data.accessToken).toBeTruthy();
  });
});

describe('change / forgot / reset password over HTTP', () => {
  it('change-password: needs auth, validates policy, returns a new session cookie', async () => {
    await makeUser({ email: 'ali@example.com' });
    const { body, refresh } = await loginAs('ali@example.com');
    const token = body.data.accessToken as string;
    expect((await call(changePasswordPOST, '/x', { body: {} })).status).toBe(401);
    const weak = await call(changePasswordPOST, '/x', {
      token,
      body: { currentPassword: PASSWORD, newPassword: 'short' },
    });
    expect(weak.status).toBe(422);
    const wrong = await call(changePasswordPOST, '/x', {
      token,
      body: { currentPassword: 'nope-nope-nope', newPassword: 'a brand new passphrase' },
    });
    expect(wrong.status).toBe(400);
    expect((await json(wrong)).error.code).toBe(ERROR_CODES.PASSWORD_INCORRECT);
    const ok = await call(changePasswordPOST, '/x', {
      token,
      body: { currentPassword: PASSWORD, newPassword: 'a brand new passphrase' },
    });
    expect(ok.status).toBe(200);
    expect(cookieValue(ok)).toBeTruthy();
    expect((await call(refreshPOST, '/api/auth/refresh', { cookie: refresh })).status).toBe(401); // old session gone
  });

  it('forgot-password answers identically for known and unknown emails', async () => {
    await makeUser({ email: 'ali@example.com' });
    const known = await call(forgotPOST, '/x', { body: { email: 'ali@example.com' } });
    const unknown = await call(forgotPOST, '/x', { body: { email: 'ghost@example.com' } });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await json(known)).toEqual(await json(unknown));
    expect(mail.sent).toHaveLength(1);
  });

  it('full reset flow: forgot -> reset (single use) -> login with the new password', async () => {
    await makeUser({ email: 'ali@example.com' });
    await call(forgotPOST, '/x', { body: { email: 'ali@example.com' } });
    const token = decodeURIComponent(/#token=(\S+)/.exec(mail.sent[0]?.text ?? '')?.[1] ?? '');
    const weak = await call(resetPOST, '/x', { body: { token, newPassword: 'short' } });
    expect(weak.status).toBe(422);
    const ok = await call(resetPOST, '/x', {
      body: { token, newPassword: 'my new long passphrase' },
    });
    expect(ok.status).toBe(200);
    const again = await call(resetPOST, '/x', {
      body: { token, newPassword: 'another new passphrase' },
    });
    expect(again.status).toBe(400);
    expect((await json(again)).error.code).toBe(ERROR_CODES.RESET_TOKEN_INVALID);
    expect((await loginAs('ali@example.com', 'my new long passphrase')).res.status).toBe(200);
    expect((await loginAs('ali@example.com')).res.status).toBe(401);
  });
});

describe('secrets never appear in logs or responses', () => {
  it('runs a full auth lifecycle and finds no password, token, email, phone or hash anywhere', async () => {
    logs.length = 0;
    const bodies: string[] = [];
    const secrets: string[] = [];
    const capture = async (res: Response) => {
      const clone = res.clone();
      bodies.push(await clone.text());
      return res;
    };

    const email = 'secret.person@example.com';
    const phone = '+8801712345678';
    const newPassword = 'rotated super secret passphrase';
    const resetPasswordValue = 'reset-flow secret passphrase';
    const u = await makeUser({ email, phone, password: 'initial super secret password' });
    secrets.push(email, phone, 'initial super secret password', newPassword, resetPasswordValue);

    const login = await capture(
      await call(loginPOST, '/api/auth/login', {
        body: { email, password: 'initial super secret password' },
      }),
    );
    const data = (await json(login)).data;
    const refresh1 = cookieValue(login) as string;
    secrets.push(data.accessToken, refresh1);

    await capture(
      await call(loginPOST, '/api/auth/login', {
        body: { email, password: 'WRONG-secret-guess-1' },
      }),
    );
    secrets.push('WRONG-secret-guess-1');
    await capture(await call(mePOST, '/api/auth/me', { method: 'GET', token: data.accessToken }));
    const rotated = await capture(
      await call(refreshPOST, '/api/auth/refresh', { cookie: refresh1 }),
    );
    secrets.push(cookieValue(rotated) as string, (await json(rotated)).data.accessToken);
    await capture(await call(refreshPOST, '/api/auth/refresh', { cookie: refresh1 })); // replay
    await capture(await call(forgotPOST, '/x', { body: { email } }));
    const resetToken = decodeURIComponent(
      /#token=(\S+)/.exec(mail.sent.at(-1)?.text ?? '')?.[1] ?? '',
    );
    secrets.push(resetToken);
    await capture(
      await call(resetPOST, '/x', { body: { token: resetToken, newPassword: resetPasswordValue } }),
    );
    const relogin = await capture(
      await call(loginPOST, '/api/auth/login', { body: { email, password: resetPasswordValue } }),
    );
    const token2 = (await json(relogin)).data.accessToken as string;
    secrets.push(token2);
    await capture(
      await call(changePasswordPOST, '/x', {
        token: token2,
        body: { currentPassword: resetPasswordValue, newPassword },
      }),
    );
    await capture(
      await call(loginPOST, '/api/auth/login', {
        rawBody: `{"email":"${email}","password":"bad json`,
      }),
    );
    await capture(
      await call(loginPOST, '/api/auth/login', { body: { email, password: { $ne: 'x' } } }),
    );

    const passwordHash = (await UserModel.findById(u._id).select('+passwordHash'))
      ?.passwordHash as string;
    secrets.push(passwordHash);

    expect(logs.length).toBeGreaterThan(10); // the test is not vacuous
    expect(logs.some((l) => l.includes('request completed'))).toBe(true);
    const allLogs = logs.join('\n');
    const allBodies = bodies.join('\n');
    for (const secret of secrets) {
      expect(allLogs, `log leaked a secret starting with "${secret.slice(0, 6)}"`).not.toContain(
        secret,
      );
    }
    // response bodies: the user's own profile (email/phone) is returned to them on purpose; secrets never are
    for (const secret of [
      'initial super secret password',
      newPassword,
      resetPasswordValue,
      'WRONG-secret-guess-1',
      passwordHash,
      refresh1,
      resetToken,
    ]) {
      expect(allBodies).not.toContain(secret);
    }
    expect(allBodies).not.toMatch(/\$argon2|passwordHash|tokenHash/);
  });
});
