import type { Types } from 'mongoose';
import type { PublicUser } from '@re-crm/shared';
import type { UserDoc } from '../models/user.model';

type UserLike = UserDoc & { _id: Types.ObjectId; createdAt?: Date };

/** Explicit allow-list DTO: nothing sensitive (hash, lock state) can leak by accident. */
export function toPublicUser(u: UserLike): PublicUser {
  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    phone: u.phone ?? null,
    roles: [...u.roles],
    status: u.status,
    teamId: u.teamId ? String(u.teamId) : null,
    onLeaveUntil:
      u.onLeaveUntil && u.onLeaveUntil > new Date() ? u.onLeaveUntil.toISOString() : null,
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    createdAt: (u.createdAt ?? new Date(0)).toISOString(),
  };
}
