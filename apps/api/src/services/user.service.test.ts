import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, ROLES } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { toAppError } from '../lib/error-mapper';
import { MemoryEmailProvider, setEmailProvider } from '../email/provider';
import { AuditLogModel } from '../models/audit-log.model';
import { PasswordTokenModel } from '../models/password-token.model';
import { RefreshTokenModel } from '../models/refresh-token.model';
import { UserModel } from '../models/user.model';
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
import { login, resetPassword } from './auth.service';
import {
  assignRoles,
  assignTeam,
  createUser,
  deactivateUser,
  getUser,
  inviteUser,
  listUsers,
  reactivateUser,
  updateUser,
} from './user.service';

const mail = new MemoryEmailProvider();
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

const admin = () => makeUser({ roles: ['ADMIN'], email: 'admin@example.com' });
const newUser = {
  name: 'New Person',
  email: 'new@example.com',
  phone: '+8801712345678',
  roles: ['AGENT'] as Role[],
  password: 'a perfectly fine passphrase',
};

describe('permissions: only ADMIN manages users (every other role is forbidden)', () => {
  const nonAdmins = ROLES.filter((r) => r !== 'ADMIN');
  const target = () => makeUser({ roles: ['AGENT'] });
  const id = () => String(new Types.ObjectId());

  it.each(nonAdmins)(
    '%s cannot create, invite, update, deactivate, reactivate, assign roles or team',
    async (role) => {
      const actor = actorOf(await makeUser({ roles: [role] }));
      const t = String((await target())._id);
      const calls: Array<() => Promise<unknown>> = [
        () => createUser(actor, newUser, meta),
        () => inviteUser(actor, { name: 'x', email: 'i@example.com', roles: ['AGENT'] }, meta),
        () => updateUser(actor, t, { name: 'Hacked' }, meta),
        () => deactivateUser(actor, t, meta),
        () => reactivateUser(actor, t, meta),
        () => assignRoles(actor, t, { roles: ['ADMIN'] }, meta),
        () => assignTeam(actor, t, { teamId: id() }, meta),
      ];
      for (const call of calls) await expect(call()).rejects.toMatchObject({ status: 403 });
      // nothing changed, nothing audited
      expect((await UserModel.findById(t))?.roles).toEqual(['AGENT']);
      expect(await AuditLogModel.countDocuments()).toBe(0);
    },
  );

  it('privilege escalation is impossible: an AGENT cannot make themselves ADMIN', async () => {
    const agent = await makeUser({ roles: ['AGENT'] });
    await expect(
      assignRoles(actorOf(agent), String(agent._id), { roles: ['ADMIN'] }, meta),
    ).rejects.toMatchObject({ status: 403 });
    expect((await UserModel.findById(agent._id))?.roles).toEqual(['AGENT']);
  });
});

describe('create user', () => {
  it('creates an active user with a hashed password and audits it', async () => {
    const a = await admin();
    const user = await createUser(actorOf(a), newUser, meta);
    expect(user).toMatchObject({
      email: 'new@example.com',
      status: 'active',
      roles: ['AGENT'],
      phone: '+8801712345678',
    });
    expect(JSON.stringify(user)).not.toMatch(/passwordHash|argon2|passphrase/);
    const stored = await UserModel.findById(user.id).select('+passwordHash');
    expect(stored?.passwordHash?.startsWith('$argon2id$')).toBe(true);
    await expect(
      login({ email: 'new@example.com', password: newUser.password }, meta),
    ).resolves.toBeTruthy();
    expect(await auditActions({ action: 'user.created' })).toHaveLength(1);
  });

  it('rejects a duplicate email (409) and rolls back the audit entry', async () => {
    const a = await admin();
    await createUser(actorOf(a), newUser, meta);
    await expect(
      createUser(actorOf(a), { ...newUser, phone: '+8801811111111' }, meta),
    ).rejects.toSatisfy((e: unknown) => toAppError(e).appError.status === 409);
    expect(await auditActions({ action: 'user.created' })).toHaveLength(1);
  });

  it('rejects a duplicate phone', async () => {
    const a = await admin();
    await createUser(actorOf(a), newUser, meta);
    await expect(
      createUser(actorOf(a), { ...newUser, email: 'other@example.com' }, meta),
    ).rejects.toSatisfy((e: unknown) => toAppError(e).appError.status === 409);
  });
});

describe('invite user', () => {
  it('creates an invited user, emails a link, and the invite link sets the password and activates', async () => {
    const a = await admin();
    const user = await inviteUser(
      actorOf(a),
      { name: 'Invitee', email: 'inv@example.com', roles: ['MARKETING'] },
      meta,
    );
    expect(user.status).toBe('invited');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe('inv@example.com');
    await expect(
      login({ email: 'inv@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({ status: 401 });

    const token = decodeURIComponent(/#token=(\S+)/.exec(mail.sent[0]?.text ?? '')?.[1] ?? '');
    const row = await PasswordTokenModel.findOne({});
    expect(row?.purpose).toBe('invite');
    expect((row?.expiresAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(71 * 3_600_000);

    await resetPassword({ token, newPassword: 'invitee chosen passphrase' }, meta);
    expect((await UserModel.findById(user.id))?.status).toBe('active');
    await expect(
      login({ email: 'inv@example.com', password: 'invitee chosen passphrase' }, meta),
    ).resolves.toBeTruthy();
    expect(await auditActions({ action: 'user.invited' })).toHaveLength(1);
  });

  it('sends no email and creates no token when the invite fails (duplicate email)', async () => {
    const a = await admin();
    await expect(
      inviteUser(actorOf(a), { name: 'Dup', email: 'admin@example.com', roles: ['AGENT'] }, meta),
    ).rejects.toSatisfy((e: unknown) => toAppError(e).appError.status === 409);
    expect(mail.sent).toHaveLength(0);
    expect(await PasswordTokenModel.countDocuments()).toBe(0);
  });
});

describe('update, roles, team', () => {
  it('updates profile fields and audits which fields (not values)', async () => {
    const a = await admin();
    const u = await makeUser({});
    const out = await updateUser(
      actorOf(a),
      String(u._id),
      { name: 'Renamed', phone: '+8801999999999' },
      meta,
    );
    expect(out).toMatchObject({ name: 'Renamed', phone: '+8801999999999' });
    const entry = await AuditLogModel.findOne({ action: 'user.updated' }).lean();
    expect(entry?.metadata).toEqual({ fields: ['name', 'phone'] });
    expect(JSON.stringify(entry)).not.toContain('+8801999999999');
  });

  it('returns 404 for an unknown user', async () => {
    const a = await admin();
    await expect(
      updateUser(actorOf(a), String(new Types.ObjectId()), { name: 'x' }, meta),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('assigns roles and records before/after in the audit log', async () => {
    const a = await admin();
    const u = await makeUser({ roles: ['AGENT'] });
    const out = await assignRoles(
      actorOf(a),
      String(u._id),
      { roles: ['SALES_MANAGER', 'MARKETING'] },
      meta,
    );
    expect(out.roles).toEqual(['SALES_MANAGER', 'MARKETING']);
    const entry = await AuditLogModel.findOne({ action: 'user.roles_changed' }).lean();
    expect(entry).toMatchObject({
      actorId: a._id,
      targetId: String(u._id),
      metadata: { from: ['AGENT'], to: ['SALES_MANAGER', 'MARKETING'] },
    });
  });

  it('a role change takes effect immediately for authorization (roles are read from the DB)', async () => {
    const a = await admin();
    const u = await makeUser({ roles: ['ADMIN'] });
    await assignRoles(actorOf(a), String(u._id), { roles: ['VIEWER'] }, meta);
    const fresh = await UserModel.findById(u._id);
    await expect(
      createUser(actorOf(fresh as NonNullable<typeof fresh>), newUser, meta),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('assigns and clears a team', async () => {
    const a = await admin();
    const u = await makeUser({});
    const team = String(new Types.ObjectId());
    expect((await assignTeam(actorOf(a), String(u._id), { teamId: team }, meta)).teamId).toBe(team);
    expect((await assignTeam(actorOf(a), String(u._id), { teamId: null }, meta)).teamId).toBeNull();
    expect(await auditActions({ action: 'user.team_changed' })).toHaveLength(2);
  });

  it('protects the last admin and self-demotion', async () => {
    const a = await admin();
    await expect(
      assignRoles(actorOf(a), String(a._id), { roles: ['AGENT'] }, meta),
    ).rejects.toMatchObject({ status: 403 });
    const other = await makeUser({ roles: ['ADMIN'] });
    // two admins: demoting the other is fine
    await expect(
      assignRoles(actorOf(a), String(other._id), { roles: ['AGENT'] }, meta),
    ).resolves.toBeTruthy();
    // now `a` is the only admin and a second admin-actor does not exist; fabricate one that is inactive
    const ghost = await makeUser({ roles: ['ADMIN'], status: 'inactive' });
    await expect(
      assignRoles(actorOf(ghost), String(a._id), { roles: ['AGENT'] }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.LAST_ADMIN });
  });
});

describe('deactivate / reactivate', () => {
  it('deactivates: blocks login, revokes every session, audits', async () => {
    const a = await admin();
    const u = await makeUser({ email: 'ali@example.com' });
    await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    await login({ email: 'ali@example.com', password: PASSWORD }, meta);
    const out = await deactivateUser(actorOf(a), String(u._id), meta);
    expect(out.status).toBe('inactive');
    expect(await RefreshTokenModel.countDocuments({ userId: u._id, revokedAt: null })).toBe(0);
    await expect(
      login({ email: 'ali@example.com', password: PASSWORD }, meta),
    ).rejects.toMatchObject({ status: 403, code: ERROR_CODES.ACCOUNT_DISABLED });
    const entry = await AuditLogModel.findOne({ action: 'user.deactivated' });
    expect(entry).toMatchObject({ targetId: String(u._id), success: true });
  });

  it('cannot deactivate yourself or the last active admin', async () => {
    const a = await admin();
    await expect(deactivateUser(actorOf(a), String(a._id), meta)).rejects.toMatchObject({
      status: 403,
    });
    const ghost = await makeUser({ roles: ['ADMIN'], status: 'inactive' });
    await expect(deactivateUser(actorOf(ghost), String(a._id), meta)).rejects.toMatchObject({
      code: ERROR_CODES.LAST_ADMIN,
    });
    expect((await UserModel.findById(a._id))?.status).toBe('active');
  });

  it('reactivates, clearing any lock; users without a password return to invited', async () => {
    const a = await admin();
    const u = await makeUser({ email: 'ali@example.com' });
    await deactivateUser(actorOf(a), String(u._id), meta);
    await UserModel.updateOne(
      { _id: u._id },
      { $set: { lockedUntil: new Date(Date.now() + 60_000), failedLoginCount: 3 } },
    );
    expect((await reactivateUser(actorOf(a), String(u._id), meta)).status).toBe('active');
    expect((await UserModel.findById(u._id))?.lockedUntil).toBeNull();
    const inv = await makeUser({ status: 'inactive', password: null });
    expect((await reactivateUser(actorOf(a), String(inv._id), meta)).status).toBe('invited');
    expect(await auditActions({ action: 'user.reactivated' })).toHaveLength(2);
  });
});

describe('list/get with record scope', () => {
  const team1 = new Types.ObjectId();
  const team2 = new Types.ObjectId();
  const seed = async () => {
    const a = await admin();
    const mgr = await makeUser({
      roles: ['SALES_MANAGER'],
      teamId: team1,
      email: 'mgr@example.com',
    });
    const mate = await makeUser({ roles: ['AGENT'], teamId: team1, email: 'mate@example.com' });
    const stranger = await makeUser({
      roles: ['AGENT'],
      teamId: team2,
      email: 'stranger@example.com',
    });
    return { a, mgr, mate, stranger };
  };
  const emails = (r: { items: unknown[] }) =>
    (r.items as Array<{ email: string }>).map((i) => i.email).sort();

  it('ADMIN sees everyone; SALES_MANAGER sees their team (and themselves) only', async () => {
    const { a, mgr } = await seed();
    expect(emails(await listUsers(actorOf(a), new URLSearchParams()))).toHaveLength(4);
    expect(emails(await listUsers(actorOf(mgr), new URLSearchParams()))).toEqual([
      'mate@example.com',
      'mgr@example.com',
    ]);
  });

  it('roles without user:read (AGENT, PARTNER, MARKETING, VIEWER) are forbidden', async () => {
    const { mate } = await seed();
    for (const roles of [['AGENT'], ['PARTNER'], ['MARKETING'], ['VIEWER']] as Role[][]) {
      const actor = { ...actorOf(mate), roles };
      await expect(listUsers(actor, new URLSearchParams())).rejects.toMatchObject({ status: 403 });
      await expect(getUser(actor, String(mate._id))).rejects.toMatchObject({ status: 403 });
    }
  });

  it('getUser: manager reads a teammate; a user outside the scope looks like 404', async () => {
    const { mgr, mate, stranger } = await seed();
    await expect(getUser(actorOf(mgr), String(mate._id))).resolves.toMatchObject({
      email: 'mate@example.com',
    });
    await expect(getUser(actorOf(mgr), String(stranger._id))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('a client cannot widen the scope with filters (teamId of another team)', async () => {
    const { mgr } = await seed();
    const r = await listUsers(
      actorOf(mgr),
      new URLSearchParams({ [`filter[teamId]`]: String(team2) }),
    );
    expect(r.items).toHaveLength(0);
  });

  it('paginates, filters and sorts with the whitelist; rejects others', async () => {
    const { a } = await seed();
    const r = await listUsers(actorOf(a), new URLSearchParams({ pageSize: '2', sort: 'email' }));
    expect(r).toMatchObject({ page: 1, pageSize: 2, total: 4, totalPages: 2 });
    const f = await listUsers(
      actorOf(a),
      new URLSearchParams({ 'filter[roles]': 'SALES_MANAGER' }),
    );
    expect(emails(f)).toEqual(['mgr@example.com']);
    await expect(
      listUsers(actorOf(a), new URLSearchParams({ sort: 'passwordHash' })),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      listUsers(actorOf(a), new URLSearchParams({ 'filter[passwordHash]': 'x' })),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('list items never contain secrets', async () => {
    const { a } = await seed();
    const raw = JSON.stringify(await listUsers(actorOf(a), new URLSearchParams()));
    expect(raw).not.toMatch(/passwordHash|argon2|failedLoginCount|lockedUntil/);
  });
});
