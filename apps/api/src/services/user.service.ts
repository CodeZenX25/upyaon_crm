import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type {
  AssignRolesBody,
  AssignTeamBody,
  CreateUserBody,
  InviteUserBody,
  Paginated,
  PublicUser,
  Role,
  SetLeaveBody,
  UpdateUserBody,
} from '@re-crm/shared';
import { inviteEmail } from '../email/templates';
import { sendEmailSafely } from '../email/provider';
import { hashPassword } from '../lib/auth/password';
import { requirePermission, scopeFilter } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { RefreshTokenModel } from '../models/refresh-token.model';
import { UserModel } from '../models/user.model';
import type { UserDoc } from '../models/user.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { createInviteToken } from './auth.service';
import { toPublicUser } from './user.mapper';

export const USER_LIST_CONFIG: ListQueryConfig = {
  sortable: ['createdAt', 'name', 'email', 'lastLoginAt'],
  filterable: {
    status: { type: 'enum', values: ['active', 'invited', 'inactive'] },
    roles: {
      type: 'enum',
      values: ['ADMIN', 'MARKETING', 'SALES_MANAGER', 'AGENT', 'PARTNER', 'VIEWER'],
    },
    teamId: { type: 'objectId' },
    createdAt: { type: 'date', ops: ['gte', 'lte'] },
  },
  defaultSort: '-createdAt',
};

const oid = (id: string) => new Types.ObjectId(id);
const target = (id: string) => ({ targetType: 'user', targetId: id });

/** Users an actor may see: ADMIN all, SALES_MANAGER their team (and self), others only themselves. */
const visibleUsers = (actor: Actor) =>
  scopeFilter(actor, { ownerField: '_id', teamField: 'teamId' });

async function loadUser(id: string, session?: ClientSession) {
  // +passwordHash: reactivateUser needs to know whether a password was ever set
  const user = await UserModel.findById(id)
    .select('+passwordHash')
    .session(session ?? null);
  if (!user) throw new NotFoundError('User not found');
  return user;
}

const activeAdminCount = (excludeId: string, session?: ClientSession) =>
  UserModel.countDocuments({
    roles: 'ADMIN',
    status: 'active',
    _id: { $ne: oid(excludeId) },
  }).session(session ?? null);

export async function createUser(
  actor: Actor,
  input: CreateUserBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:create');
  const passwordHash = await hashPassword(input.password);
  return withTransaction(async (tx) => {
    const [user] = await UserModel.create(
      [
        {
          name: input.name,
          email: input.email,
          phone: input.phone ?? null,
          passwordHash,
          roles: input.roles,
          status: 'active',
          teamId: input.teamId ? oid(input.teamId) : null,
          passwordChangedAt: new Date(),
        },
      ],
      { session: tx.session, ordered: true },
    );
    if (!user) throw new Error('user not created');
    await recordAudit(
      {
        action: 'user.created',
        actorId: actor.id,
        ...target(String(user._id)),
        metadata: { roles: input.roles },
      },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

export async function inviteUser(
  actor: Actor,
  input: InviteUserBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:invite');
  const { user, token } = await withTransaction(async (tx) => {
    const [created] = await UserModel.create(
      [
        {
          name: input.name,
          email: input.email,
          phone: input.phone ?? null,
          roles: input.roles,
          status: 'invited',
          teamId: input.teamId ? oid(input.teamId) : null,
        },
      ],
      { session: tx.session, ordered: true },
    );
    if (!created) throw new Error('user not created');
    const inviteToken = await createInviteToken(created._id, tx.session);
    await recordAudit(
      {
        action: 'user.invited',
        actorId: actor.id,
        ...target(String(created._id)),
        metadata: { roles: input.roles },
      },
      meta,
      tx.session,
    );
    return { user: created, token: inviteToken };
  });
  // After commit: the email must not go out for a rolled-back invite.
  await sendEmailSafely(inviteEmail(user.email, user.name, token));
  return toPublicUser(user);
}

export async function listUsers(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<unknown>> {
  requirePermission(actor, 'user:read');
  const query = buildListQuery(params, USER_LIST_CONFIG);
  const page = await paginate<UserDoc>(UserModel, query, visibleUsers(actor), { lean: false });
  return {
    ...page,
    items: (page.items as Array<UserDoc & { _id: Types.ObjectId }>).map(toPublicUser),
  };
}

export async function getUser(actor: Actor, id: string): Promise<PublicUser> {
  requirePermission(actor, 'user:read');
  // Outside the actor's scope looks exactly like "does not exist".
  const user = await UserModel.findOne({ $and: [{ _id: oid(id) }, visibleUsers(actor)] });
  if (!user) throw new NotFoundError('User not found');
  return toPublicUser(user);
}

export async function updateUser(
  actor: Actor,
  id: string,
  input: UpdateUserBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:update');
  return withTransaction(async (tx) => {
    const user = await loadUser(id, tx.session);
    if (input.name !== undefined) user.name = input.name;
    if (input.email !== undefined) user.email = input.email;
    if (input.phone !== undefined) user.phone = input.phone;
    await user.save({ session: tx.session });
    await recordAudit(
      {
        action: 'user.updated',
        actorId: actor.id,
        ...target(id),
        metadata: { fields: Object.keys(input) },
      },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

export async function deactivateUser(
  actor: Actor,
  id: string,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:deactivate');
  if (id === actor.id) throw new ForbiddenError('You cannot deactivate your own account');
  return withTransaction(async (tx) => {
    const user = await loadUser(id, tx.session);
    if (
      user.roles.includes('ADMIN') &&
      user.status === 'active' &&
      (await activeAdminCount(id, tx.session)) === 0
    )
      throw new ConflictError('Cannot deactivate the last active admin', {
        code: ERROR_CODES.LAST_ADMIN,
      });
    user.status = 'inactive';
    await user.save({ session: tx.session });
    // Sign the user out everywhere. Their access token stops working at once (status is checked per request).
    await RefreshTokenModel.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'user_deactivated' } },
      { session: tx.session },
    );
    await recordAudit(
      { action: 'user.deactivated', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

export async function reactivateUser(
  actor: Actor,
  id: string,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:deactivate');
  return withTransaction(async (tx) => {
    const user = await loadUser(id, tx.session);
    if (user.status === 'inactive')
      user.status =
        user.passwordHash === undefined || user.passwordHash === null ? 'invited' : 'active';
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    await user.save({ session: tx.session });
    await recordAudit(
      { action: 'user.reactivated', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

export async function assignRoles(
  actor: Actor,
  id: string,
  input: AssignRolesBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:assignRole');
  return withTransaction(async (tx) => {
    const user = await loadUser(id, tx.session);
    const before: Role[] = [...user.roles];
    const losesAdmin = before.includes('ADMIN') && !input.roles.includes('ADMIN');
    if (losesAdmin) {
      if (id === actor.id) throw new ForbiddenError('You cannot remove your own admin role');
      if (user.status === 'active' && (await activeAdminCount(id, tx.session)) === 0)
        throw new ConflictError('Cannot remove the last active admin', {
          code: ERROR_CODES.LAST_ADMIN,
        });
    }
    user.roles = input.roles;
    await user.save({ session: tx.session });
    await recordAudit(
      {
        action: 'user.roles_changed',
        actorId: actor.id,
        ...target(id),
        metadata: { from: before, to: input.roles },
      },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

export async function assignTeam(
  actor: Actor,
  id: string,
  input: AssignTeamBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'user:assignTeam');
  return withTransaction(async (tx) => {
    const user = await loadUser(id, tx.session);
    const before = user.teamId ? String(user.teamId) : null;
    user.teamId = input.teamId ? oid(input.teamId) : null;
    await user.save({ session: tx.session });
    await recordAudit(
      {
        action: 'user.team_changed',
        actorId: actor.id,
        ...target(id),
        metadata: { from: before, to: input.teamId },
      },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}

/** Someone on leave gets no automatic leads. Set by those who hand out leads, for their own people. */
export async function setLeave(
  actor: Actor,
  id: string,
  input: SetLeaveBody,
  meta: RequestMeta,
): Promise<PublicUser> {
  requirePermission(actor, 'lead:assign');
  const until = input.until ? new Date(input.until) : null;
  if (until && until <= new Date())
    throw new ValidationError('Leave must end in the future', {
      details: [{ path: 'until', code: 'past' }],
    });
  return withTransaction(async (tx) => {
    const user = await UserModel.findOneAndUpdate(
      { $and: [{ _id: oid(id) }, visibleUsers(actor)] },
      { $set: { onLeaveUntil: until } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!user) throw new NotFoundError('User not found');
    await recordAudit(
      {
        action: 'user.leave_changed',
        actorId: actor.id,
        ...target(id),
        metadata: { until: until?.toISOString() ?? null },
      },
      meta,
      tx.session,
    );
    return toPublicUser(user);
  });
}
