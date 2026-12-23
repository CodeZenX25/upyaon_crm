import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { MemoryEmailProvider, setEmailProvider } from '../email/provider';
import { verifyAccessToken, hashToken } from '../lib/auth/tokens';
import { PasswordTokenModel } from '../models/password-token.model';
import { RefreshTokenModel } from '../models/refresh-token.model';
import { UserModel } from '../models/user.model';
import { AuditLogModel } from '../models/audit-log.model';
import { closeTestDb, openTestDb } from '../test/db';
import {
  PASSWORD,
  actorOf,
  auditActions,
  clearAuthData,
  initModels,
  makeUser,
  meta,
} from '../test/auth-helpers';
import {
  changePassword,
  forgotPassword,
  login,
  logout,
  logoutAll,
  me,
  refresh,
  resetPassword,
} from './auth.service';

const mail = new MemoryEmailProvider();
const tokenFromMail = (i = mail.sent.length - 1) =>
  decodeURIComponent(/#token=(\S+)/.exec(mail.sent[i]?.text ?? '')?.[1] ?? '');

beforeAll(async () => {
  await openTestDb();
  await initModels();
  setEmailProvider(mail);
});
afterAll(async () => {
  setEmailProvider(undefined);
  await closeTestDb();
});
beforeEach(async () => {
  await clearAuthData();
  mail.sent.length = 0;
});

describe('login', () => {
  it('succeeds: returns a 15-minute access token + refresh token, updates lastLoginAt, audits', async () => {
    const u = await makeUser({ email: 'ali@example.com', roles: ['AGENT'] });
    const r = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    expect(r.session.tokenType).toBe('Bearer');
    expect(r.session.expiresIn).toBe(900);
    expect(r.session.user).toMatchObject({ email: 'ali@example.com', roles: ['AGENT'] });
    expect((await verifyAccessToken(r.session.accessToken)).userId).toBe(String(u._id));
    expect(r.refreshToken.length).toBeGreaterThan(40);
    const fresh = await UserModel.findById(u._id);
    expect(fresh?.lastLoginAt).toBeInstanceOf(Date);
    expect(await auditActions()).toEqual(['auth.login']);
  });

  it('stores only a hash of the refresh token, with ip and user agent', async () => {
    await makeUser({ email: 'ali@example.com' });
    const r = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    const rows = await RefreshTokenModel.find({});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashToken(r.refreshToken));
    expect(JSON.stringify(rows[0])).not.toContain(r.refreshToken);
    expect(rows[0]).toMatchObject({ ip: meta.ip, userAgent: 'vitest' });
  });

  it('fails with the SAME generic error for a wrong password and an unknown email', async () => {
    await makeUser({ email: 'ali@example.com' });
    const wrong = await login({ email: 'ali@example.com', password: 'nope-nope-nope' }, meta).catch(
      (e) => e,
    );
    const unknown = await login({ email: 'ghost@example.com', password: PASSWORD }, meta).catch(
      (e) => e,
    );
    for (const e of [wrong, unknown]) {
      expect(e).toMatchObject({ status: 401, code: ERROR_CODES.INVALID_CREDENTIALS });
    }
    expect(wrong.message).toBe(unknown.message);
    expect(await auditActions()).toEqual(['auth.login_failed', 'auth.login_failed']);
  });

  it('audit of a failed login never contains the email or password', async () => {
    await login({ email: 'ghost@example.com', password: 'secret-attempt-123' }, meta).catch(
      () => 0,
    );
    const raw = JSON.stringify(await AuditLogModel.find({}).lean());
    expect(raw).not.toContain('ghost@example.com');
    expect(raw).not.toContain('secret-attempt-123');
  });

  it('rejects invited (no password) and inactive users; inactive only after a correct password', async () => {
    await makeUser({ email: 'inv@example.com', status: 'invited', password: null });
    await expect(
      login({ email: 'inv@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
    });
    await makeUser({ email: 'off@example.com', status: 'inactive' });
    await expect(
      login({ email: 'off@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({
      status: 403,
      code: ERROR_CODES.ACCOUNT_DISABLED,
    });
    await expect(
      login({ email: 'off@example.com', password: 'wrong-wrong-1' }, meta),
    ).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.INVALID_CREDENTIALS,
    });
  });
});

describe('lockout', () => {
  it('locks for 15 minutes on the 5th failure, then refuses even the right password', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    for (let i = 1; i <= 4; i++) {
      await expect(
        login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta),
      ).rejects.toMatchObject({
        status: 401,
      });
      expect((await UserModel.findById(u._id))?.failedLoginCount).toBe(i);
    }
    const fifth = await login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(
      (e) => e,
    );
    expect(fifth).toMatchObject({ status: 429, code: ERROR_CODES.ACCOUNT_LOCKED });
    expect(Number(fifth.headers['Retry-After'])).toBeGreaterThan(14 * 60);

    const locked = (await UserModel.findById(u._id))?.lockedUntil;
    expect(locked).toBeInstanceOf(Date);
    const minutes = ((locked as Date).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.5);
    expect(minutes).toBeLessThanOrEqual(15);

    // correct password while locked: still refused, lock not extended
    const during = await login({ email: 'ali@example.com', password: PASSWORD }, meta).catch(
      (e) => e,
    );
    expect(during).toMatchObject({ status: 429, code: ERROR_CODES.ACCOUNT_LOCKED });
    expect((await UserModel.findById(u._id))?.lockedUntil?.getTime()).toBe(
      (locked as Date).getTime(),
    );
    expect(await RefreshTokenModel.countDocuments()).toBe(0);
  });

  it('unlocks once lockedUntil has passed and resets the counter on success', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 5; i++)
      await login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(() => 0);
    await UserModel.updateOne(
      { _id: u._id },
      { $set: { lockedUntil: new Date(Date.now() - 1000) } },
    );
    const r = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    expect(r.session.user.email).toBe('ali@example.com');
    const fresh = await UserModel.findById(u._id);
    expect(fresh?.failedLoginCount).toBe(0);
    expect(fresh?.lockedUntil).toBeNull();
  });

  it('a successful login resets earlier failures', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 3; i++)
      await login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(() => 0);
    await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    expect((await UserModel.findById(u._id))?.failedLoginCount).toBe(0);
  });

  it('writes audit entries for failures and for the lock', async () => {
    await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 5; i++)
      await login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(() => 0);
    const locks = await AuditLogModel.countDocuments({ 'metadata.reason': 'account_locked' });
    expect(locks).toBe(1);
    expect(
      await AuditLogModel.countDocuments({ action: 'auth.login_failed', success: false }),
    ).toBe(6);
  });

  it('concurrent wrong passwords cannot slip past the limit', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    await Promise.all(
      Array.from({ length: 12 }, () =>
        login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(() => 0),
      ),
    );
    const fresh = await UserModel.findById(u._id);
    expect(fresh?.lockedUntil).toBeInstanceOf(Date);
  });
});

describe('refresh rotation', () => {
  const loginAli = async () => {
    await makeUser({ email: 'ali@example.com' });
    return login({ email: 'ali@example.com', password: PASSWORD }, meta);
  };

  it('issues a new access + refresh token in the same family and marks the old one used', async () => {
    const first = await loginAli();
    const second = await refresh(first.refreshToken, meta);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.session.accessToken).not.toBe(first.session.accessToken);
    const rows = await RefreshTokenModel.find({}).sort({ createdAt: 1 });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.familyId).toBe(rows[1]?.familyId);
    expect(rows[0]?.usedAt).toBeInstanceOf(Date);
    expect(rows[1]?.usedAt).toBeNull();
    // the chain continues
    await expect(refresh(second.refreshToken, meta)).resolves.toBeTruthy();
  });

  it('REUSE of a rotated token revokes the whole family (including the newest token) and audits it', async () => {
    const first = await loginAli();
    const second = await refresh(first.refreshToken, meta);
    const third = await refresh(second.refreshToken, meta);

    await expect(refresh(first.refreshToken, meta)).rejects.toMatchObject({
      status: 401,
      code: ERROR_CODES.REFRESH_TOKEN_INVALID,
    });
    const rows = await RefreshTokenModel.find({});
    expect(rows.every((r) => r.revokedAt)).toBe(true);
    expect(rows.some((r) => r.revokedReason === 'reuse_detected')).toBe(true);
    // the legitimate holder of the newest token is now logged out too
    await expect(refresh(third.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    expect(await auditActions({ action: 'auth.refresh_reuse_detected' })).toHaveLength(1);
  });

  it('reuse only revokes that family: other devices stay logged in', async () => {
    const phone = await loginAli();
    const laptop = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    const phone2 = await refresh(phone.refreshToken, meta);
    await refresh(phone.refreshToken, meta).catch(() => 0); // replay on the phone family
    await expect(refresh(phone2.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    await expect(refresh(laptop.refreshToken, meta)).resolves.toBeTruthy();
  });

  it('two simultaneous refreshes with the same token: exactly one wins, and the family is revoked', async () => {
    const first = await loginAli();
    const results = await Promise.allSettled([
      refresh(first.refreshToken, meta),
      refresh(first.refreshToken, meta),
      refresh(first.refreshToken, meta),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    const winner = results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<
      Awaited<ReturnType<typeof refresh>>
    >;
    // stolen-token race: the winner's new token is revoked as well
    await expect(refresh(winner.value.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects missing, unknown, expired and revoked refresh tokens with 401', async () => {
    const first = await loginAli();
    await expect(refresh(undefined, meta)).rejects.toMatchObject({ status: 401 });
    await expect(refresh('x'.repeat(43), meta)).rejects.toMatchObject({ status: 401 });
    await RefreshTokenModel.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(refresh(first.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
  });

  it('never extends a family beyond its absolute lifetime', async () => {
    const first = await loginAli();
    const soon = new Date(Date.now() + 60_000);
    await RefreshTokenModel.updateOne({}, { $set: { familyExpiresAt: soon } });
    const second = await refresh(first.refreshToken, meta);
    expect(second.refreshMaxAgeSeconds).toBeLessThanOrEqual(60);
    const newest = await RefreshTokenModel.findOne({ usedAt: null });
    expect(newest?.expiresAt.getTime()).toBeLessThanOrEqual(soon.getTime());
  });

  it('refuses to refresh for a deactivated user and revokes their family', async () => {
    const first = await loginAli();
    await UserModel.updateOne({ email: 'ali@example.com' }, { $set: { status: 'inactive' } });
    await expect(refresh(first.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    expect(await RefreshTokenModel.countDocuments({ revokedAt: null })).toBe(0);
  });
});

describe('logout', () => {
  it('logout revokes the session; the refresh token no longer works; it is idempotent', async () => {
    await makeUser({ email: 'ali@example.com' });
    const r = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    await logout(r.refreshToken, meta);
    await expect(refresh(r.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    await expect(logout(r.refreshToken, meta)).resolves.toBeUndefined();
    await expect(logout(undefined, meta)).resolves.toBeUndefined();
    await expect(logout('unknown-token', meta)).resolves.toBeUndefined();
    expect(await auditActions({ action: 'auth.logout' })).toHaveLength(1);
  });

  it('logout-all signs out every device', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    const a = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    const b = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    await logoutAll(actorOf(u), meta);
    for (const t of [a, b])
      await expect(refresh(t.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    expect(await auditActions({ action: 'auth.logout_all' })).toHaveLength(1);
  });
});

describe('me', () => {
  it('returns the profile with permissions and record scope', async () => {
    const u = await makeUser({ roles: ['SALES_MANAGER'] });
    const result = await me(actorOf(u));
    expect(result.scope).toBe('team');
    expect(result.permissions).toContain('lead:assign');
    expect(result.permissions).not.toContain('user:create');
    expect(JSON.stringify(result)).not.toMatch(/passwordHash|\$argon2/);
  });
});

describe('change password', () => {
  it('changes it, signs out every other session, keeps this device logged in, audits', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    const other = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    const result = await changePassword(
      actorOf(u),
      { currentPassword: PASSWORD, newPassword: 'a brand new passphrase' },
      meta,
    );
    await expect(refresh(other.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    await expect(refresh(result.refreshToken, meta)).resolves.toBeTruthy();
    await expect(
      login({ email: 'ali@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      login({ email: 'ali@example.com', password: 'a brand new passphrase' }, meta),
    ).resolves.toBeTruthy();
    expect(await auditActions({ action: 'auth.password_changed' })).toHaveLength(1);
    expect((await UserModel.findById(u._id))?.passwordChangedAt).toBeInstanceOf(Date);
  });

  it('rejects a wrong current password and counts it towards lockout', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 5; i++)
      await expect(
        changePassword(
          actorOf(u),
          { currentPassword: 'wrong-wrong-1', newPassword: 'a brand new passphrase' },
          meta,
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.PASSWORD_INCORRECT });
    expect((await UserModel.findById(u._id))?.lockedUntil).toBeInstanceOf(Date);
  });

  it('rejects reusing the same password', async () => {
    const u = await makeUser({});
    await expect(
      changePassword(actorOf(u), { currentPassword: PASSWORD, newPassword: PASSWORD }, meta),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('forgot + reset password', () => {
  it('happy path: emails a single-use link, resets, signs out sessions, then login works', async () => {
    await makeUser({ email: 'ali@example.com' });
    const session = await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    await forgotPassword('ali@example.com', meta);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe('ali@example.com');
    const token = tokenFromMail();
    expect(token.length).toBeGreaterThan(40);

    const row = await PasswordTokenModel.findOne({});
    expect(row?.tokenHash).toBe(hashToken(token)); // only the hash is stored
    expect(JSON.stringify(row)).not.toContain(token);
    const ttlMin = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
    expect(ttlMin).toBeGreaterThan(29);
    expect(ttlMin).toBeLessThanOrEqual(30);

    await resetPassword({ token, newPassword: 'my new long passphrase' }, meta);
    await expect(refresh(session.refreshToken, meta)).rejects.toMatchObject({ status: 401 });
    await expect(
      login({ email: 'ali@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      login({ email: 'ali@example.com', password: 'my new long passphrase' }, meta),
    ).resolves.toBeTruthy();
    expect(await auditActions({ action: 'auth.password_reset' })).toHaveLength(1);
  });

  it('a reset also unlocks a locked account', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    for (let i = 0; i < 5; i++)
      await login({ email: 'ali@example.com', password: 'bad-bad-bad-1' }, meta).catch(() => 0);
    await forgotPassword('ali@example.com', meta);
    await resetPassword({ token: tokenFromMail(), newPassword: 'my new long passphrase' }, meta);
    expect((await UserModel.findById(u._id))?.lockedUntil).toBeNull();
  });

  it('the token is single use: a second use fails and the password is unchanged', async () => {
    await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    const token = tokenFromMail();
    await resetPassword({ token, newPassword: 'first new passphrase' }, meta);
    await expect(
      resetPassword({ token, newPassword: 'second new passphrase' }, meta),
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.RESET_TOKEN_INVALID,
    });
    await expect(
      login({ email: 'ali@example.com', password: 'first new passphrase' }, meta),
    ).resolves.toBeTruthy();
  });

  it('concurrent use of one token: exactly one succeeds', async () => {
    await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    const token = tokenFromMail();
    const results = await Promise.allSettled(
      ['pass one is long enough', 'pass two is long enough', 'pass three long enough'].map((p) =>
        resetPassword({ token, newPassword: p }, meta),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('an expired token is rejected', async () => {
    await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    await PasswordTokenModel.updateOne({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(
      resetPassword({ token: tokenFromMail(), newPassword: 'my new long passphrase' }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.RESET_TOKEN_INVALID });
  });

  it('rejects unknown and tampered tokens', async () => {
    await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    const token = tokenFromMail();
    const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    for (const t of [tampered, 'x'.repeat(43)])
      await expect(
        resetPassword({ token: t, newPassword: 'my new long passphrase' }, meta),
      ).rejects.toMatchObject({
        code: ERROR_CODES.RESET_TOKEN_INVALID,
      });
  });

  it('a new request invalidates the previous link (only the newest works)', async () => {
    await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    const older = tokenFromMail();
    await forgotPassword('ali@example.com', meta);
    const newer = tokenFromMail();
    await expect(
      resetPassword({ token: older, newPassword: 'my new long passphrase' }, meta),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      resetPassword({ token: newer, newPassword: 'my new long passphrase' }, meta),
    ).resolves.toBeUndefined();
  });

  it('does not reveal whether the email exists: no mail, no error, no token for unknown/inactive', async () => {
    await makeUser({ email: 'off@example.com', status: 'inactive' });
    await expect(forgotPassword('ghost@example.com', meta)).resolves.toBeUndefined();
    await expect(forgotPassword('off@example.com', meta)).resolves.toBeUndefined();
    expect(mail.sent).toHaveLength(0);
    expect(await PasswordTokenModel.countDocuments()).toBe(0);
  });

  it('a mail failure does not leak or throw', async () => {
    await makeUser({ email: 'ali@example.com' });
    setEmailProvider({ send: () => Promise.reject(new Error('smtp down')) });
    await expect(forgotPassword('ali@example.com', meta)).resolves.toBeUndefined();
    setEmailProvider(mail);
  });

  it('rolls back the token when the reset cannot complete (inactive user keeps a valid token unused)', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    await forgotPassword('ali@example.com', meta);
    await UserModel.updateOne({ _id: u._id }, { $set: { status: 'inactive' } });
    await expect(
      resetPassword({ token: tokenFromMail(), newPassword: 'my new long passphrase' }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.RESET_TOKEN_INVALID });
    expect((await PasswordTokenModel.findOne({}))?.usedAt).toBeNull();
  });
});
