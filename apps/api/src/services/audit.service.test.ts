import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConsoleEmailProvider,
  MemoryEmailProvider,
  sendEmailSafely,
  setEmailProvider,
} from '../email/provider';
import { resetConfigCache } from '../config';
import { AuditLogModel } from '../models/audit-log.model';
import { UserModel } from '../models/user.model';
import { clearAuthData, initModels, makeUser, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { recordAudit, sanitizeMetadata } from './audit.service';

beforeAll(async () => {
  await openTestDb();
  await initModels();
});
afterAll(closeTestDb);
beforeEach(clearAuthData);

describe('audit log', () => {
  it('sanitizeMetadata drops anything that looks like a secret or personal data', () => {
    const out = sanitizeMetadata({
      reason: 'x',
      count: 3,
      ok: true,
      password: 'p',
      newPassword: 'p',
      accessToken: 't',
      refreshTokenHash: 'h',
      email: 'a@b.co',
      userEmail: 'a@b.co',
      phoneNumber: '+8801',
      authorization: 'Bearer x',
      nested: { a: 1 },
      list: ['a', 'b', 3],
      long: 'x'.repeat(500),
    });
    expect(Object.keys(out).sort()).toEqual(['count', 'list', 'long', 'ok', 'reason']);
    expect(out.list).toEqual(['a', 'b']);
    expect((out.long as string).length).toBe(200);
    expect(sanitizeMetadata(undefined)).toEqual({});
  });

  it('stores ip, user agent and request id; ignores an invalid actor id', async () => {
    await recordAudit({ action: 'auth.login', actorId: 'not-an-object-id' }, meta);
    const row = await AuditLogModel.findOne({}).lean();
    expect(row).toMatchObject({
      ip: meta.ip,
      userAgent: 'vitest',
      requestId: meta.requestId,
      actorId: null,
      success: true,
    });
  });

  it('is append-only: updates, deletes and re-saves are refused', async () => {
    await recordAudit({ action: 'auth.login' }, meta);
    const doc = await AuditLogModel.findOne({});
    await expect(AuditLogModel.updateOne({}, { $set: { success: false } })).rejects.toThrow(
      /append-only/,
    );
    await expect(AuditLogModel.findOneAndUpdate({}, { $set: { success: false } })).rejects.toThrow(
      /append-only/,
    );
    await expect(AuditLogModel.deleteOne({})).rejects.toThrow(/append-only/);
    await expect(AuditLogModel.deleteMany({})).rejects.toThrow(/append-only/);
    doc?.set({ success: false });
    await expect(doc?.save()).rejects.toThrow(/append-only/);
    expect(await AuditLogModel.countDocuments({ success: true })).toBe(1);
  });
});

describe('user model', () => {
  it('toJSON never exposes the hash or lock state; the hash is not selected by default', async () => {
    const u = await makeUser({ email: 'ali@example.com' });
    const loaded = await UserModel.findById(u._id);
    expect(loaded?.passwordHash).toBeUndefined();
    const json = JSON.stringify(u.toJSON());
    expect(json).not.toMatch(/passwordHash|argon2|failedLoginCount|lockedUntil|__v/);
    expect(JSON.parse(json).id).toBe(String(u._id));
  });
});

describe('email providers', () => {
  it('console provider masks the recipient and refuses to run in production', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await new ConsoleEmailProvider().send({
      to: 'secret.person@example.com',
      subject: 'S',
      text: 'body',
    });
    const printed = write.mock.calls.map((c) => String(c[0])).join('');
    expect(printed).toContain('s***@example.com');
    expect(printed).not.toContain('secret.person');
    write.mockRestore();

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('JWT_ACCESS_SECRET', 'Zk3-random-production-secret-0123456789abcdef');
    resetConfigCache();
    await expect(
      new ConsoleEmailProvider().send({ to: 'a@b.co', subject: 'S', text: 't' }),
    ).rejects.toThrow(/production/);
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  it('sendEmailSafely reports failure instead of throwing', async () => {
    setEmailProvider({ send: () => Promise.reject(new Error('down')) });
    await expect(sendEmailSafely({ to: 'a@b.co', subject: 's', text: 't' })).resolves.toBe(false);
    const mem = new MemoryEmailProvider();
    setEmailProvider(mem);
    await expect(sendEmailSafely({ to: 'a@b.co', subject: 's', text: 't' })).resolves.toBe(true);
    expect(mem.sent).toHaveLength(1);
    setEmailProvider(undefined);
  });
});

describe('bootstrap admin', () => {
  it('creates an ADMIN who can log in, audits it, and refuses duplicates and weak passwords', async () => {
    const { createAdminUser } = await import('../lib/auth/bootstrap');
    const { login } = await import('./auth.service');
    const { id } = await createAdminUser({
      name: 'Root',
      email: 'Root@Example.com',
      password: 'a long bootstrap passphrase',
    });
    const session = await login(
      { email: 'root@example.com', password: 'a long bootstrap passphrase' },
      meta,
    );
    expect(session.session.user).toMatchObject({ id, roles: ['ADMIN'], status: 'active' });
    expect(
      await AuditLogModel.countDocuments({ action: 'user.created', 'metadata.via': 'bootstrap' }),
    ).toBe(1);
    await expect(
      createAdminUser({
        name: 'Again',
        email: 'root@example.com',
        password: 'another long passphrase',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      createAdminUser({ name: 'Weak', email: 'weak@example.com', password: 'short' }),
    ).rejects.toThrow();
  });

  it('a short password is only accepted with the dev escape hatch, never in production, never under 6', async () => {
    const { createAdminUser } = await import('../lib/auth/bootstrap');
    const { login } = await import('./auth.service');
    const short = { name: 'Dev', email: 'dev@example.com', password: 'abc12345' };
    await expect(createAdminUser(short)).rejects.toThrow();
    await createAdminUser(short, { allowShortPassword: true });
    await expect(
      login({ email: short.email, password: short.password }, meta),
    ).resolves.toBeTruthy();
    await expect(
      createAdminUser(
        { ...short, email: 'tiny@example.com', password: 'abc' },
        { allowShortPassword: true },
      ),
    ).rejects.toThrow();
    vi.stubEnv('NODE_ENV', 'production');
    await expect(
      createAdminUser({ ...short, email: 'prod@example.com' }, { allowShortPassword: true }),
    ).rejects.toThrow(/production/);
    vi.unstubAllEnvs();
  });
});
