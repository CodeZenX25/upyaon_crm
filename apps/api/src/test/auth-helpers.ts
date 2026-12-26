import type { Types } from 'mongoose';
import type { Role, UserStatus } from '@re-crm/shared';
import { hashPassword } from '../lib/auth/password';
import type { Actor } from '../lib/auth/rbac';
import type { RequestMeta } from '../services/audit.service';
import { AuditLogModel } from '../models/audit-log.model';
import { PasswordTokenModel } from '../models/password-token.model';
import { RefreshTokenModel } from '../models/refresh-token.model';
import { UserModel } from '../models/user.model';

export const PASSWORD = 'correct horse battery staple';
export const meta: RequestMeta = {
  ip: '203.0.113.9',
  userAgent: 'vitest',
  requestId: 'req-test-0001',
};

let cachedHash: Promise<string> | undefined;
const defaultHash = () => (cachedHash ??= hashPassword(PASSWORD));

let counter = 0;
export interface MakeUser {
  name?: string;
  email?: string;
  phone?: string | null;
  roles?: Role[];
  status?: UserStatus;
  teamId?: Types.ObjectId | null;
  /** null = no password (invited user). */
  password?: string | null;
}

export async function makeUser(over: MakeUser = {}) {
  const n = ++counter; // captured now: concurrent callers must not share a number
  const passwordHash =
    over.password === null
      ? null
      : over.password
        ? await hashPassword(over.password)
        : await defaultHash();
  return UserModel.create({
    name: over.name ?? `User ${n}`,
    email: over.email ?? `user${n}@example.com`,
    phone: over.phone ?? null,
    roles: over.roles ?? ['AGENT'],
    status: over.status ?? 'active',
    teamId: over.teamId ?? null,
    passwordHash,
  });
}

export const actorOf = (u: {
  _id: Types.ObjectId;
  roles: Role[];
  teamId?: Types.ObjectId | null;
}): Actor => ({
  id: String(u._id),
  roles: [...u.roles],
  teamId: u.teamId ? String(u.teamId) : null,
});

export async function initModels(): Promise<void> {
  await Promise.all(
    [UserModel, RefreshTokenModel, PasswordTokenModel, AuditLogModel].map((m) => m.init()),
  );
}

export async function clearAuthData(): Promise<void> {
  await Promise.all([
    UserModel.deleteMany({}),
    RefreshTokenModel.deleteMany({}),
    PasswordTokenModel.deleteMany({}),
    AuditLogModel.collection.deleteMany({}), // the model blocks deletes on purpose
  ]);
}

export const auditActions = async (filter: Record<string, unknown> = {}) =>
  (await AuditLogModel.find(filter).sort({ createdAt: 1, _id: 1 })).map((a) => a.action);
