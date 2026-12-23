import { Types } from 'mongoose';
import {
  ERROR_CODES,
  INVITE_TOKEN_TTL_HOURS,
  LOGIN_LOCKOUT_MINUTES,
  LOGIN_MAX_FAILED_ATTEMPTS,
  RESET_TOKEN_TTL_MINUTES,
  permissionsFor,
  scopeFor,
} from '@re-crm/shared';
import type {
  AuthSession,
  ChangePasswordBody,
  LoginBody,
  PublicUser,
  RecordScope,
  Permission,
  ResetPasswordBody,
} from '@re-crm/shared';
import type { ClientSession } from 'mongoose';
import { getConfig } from '../config';
import { resetPasswordEmail } from '../email/templates';
import { sendEmailSafely } from '../email/provider';
import { withTransaction } from '../lib/db';
import {
  BadRequestError,
  ForbiddenError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../lib/errors';
import { hashPassword, verifyPassword } from '../lib/auth/password';
import type { Actor } from '../lib/auth/rbac';
import { generateOpaqueToken, hashToken, signAccessToken } from '../lib/auth/tokens';
import { PasswordTokenModel } from '../models/password-token.model';
import type { PasswordTokenPurpose } from '../models/password-token.model';
import { RefreshTokenModel } from '../models/refresh-token.model';
import { UserModel } from '../models/user.model';
import type { UserDoc } from '../models/user.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { toPublicUser } from './user.mapper';

const DAY_MS = 86_400_000;
const invalidCredentials = () =>
  new UnauthorizedError('Invalid email or password', { code: ERROR_CODES.INVALID_CREDENTIALS });
const refreshInvalid = () =>
  new UnauthorizedError('Session is no longer valid. Please sign in again.', {
    code: ERROR_CODES.REFRESH_TOKEN_INVALID,
  });
const resetInvalid = () =>
  new BadRequestError('This link is invalid or has expired', {
    code: ERROR_CODES.RESET_TOKEN_INVALID,
  });

/** What a route handler needs: JSON body for the client, and the raw refresh token for the cookie. */
export interface SessionResult {
  session: AuthSession;
  refreshToken: string;
  refreshMaxAgeSeconds: number;
}

type UserWithId = UserDoc & { _id: Types.ObjectId; createdAt?: Date };

// ---- sessions ---------------------------------------------------------------------------------

async function issueSession(
  user: UserWithId,
  meta: RequestMeta,
  opts: { familyId?: string; familyExpiresAt?: Date; session?: ClientSession } = {},
): Promise<SessionResult> {
  const config = getConfig();
  const now = Date.now();
  const familyId = opts.familyId ?? new Types.ObjectId().toHexString();
  const familyExpiresAt =
    opts.familyExpiresAt ?? new Date(now + config.REFRESH_FAMILY_MAX_DAYS * DAY_MS);
  const expiresAt = new Date(
    Math.min(now + config.REFRESH_TOKEN_TTL_DAYS * DAY_MS, familyExpiresAt.getTime()),
  );
  const refreshToken = generateOpaqueToken();
  await RefreshTokenModel.create(
    [
      {
        userId: user._id,
        familyId,
        tokenHash: hashToken(refreshToken),
        expiresAt,
        familyExpiresAt,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        ip: meta.ip,
      },
    ],
    { session: opts.session, ordered: true },
  );
  const access = await signAccessToken({ userId: String(user._id), sessionId: familyId });
  return {
    session: {
      accessToken: access.token,
      tokenType: 'Bearer',
      expiresIn: access.expiresIn,
      user: toPublicUser(user),
    },
    refreshToken,
    refreshMaxAgeSeconds: Math.max(1, Math.floor((expiresAt.getTime() - now) / 1000)),
  };
}

async function revokeFamily(
  familyId: string,
  reason: string,
  session?: ClientSession,
): Promise<number> {
  const res = await RefreshTokenModel.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
    { session },
  );
  return res.modifiedCount;
}

async function revokeAllForUser(userId: Types.ObjectId, reason: string, session?: ClientSession) {
  await RefreshTokenModel.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
    { session },
  );
}

/** Count a bad password; lock the account for 15 minutes on the 5th. Returns true if it locked. */
async function registerFailedAttempt(userId: Types.ObjectId, meta: RequestMeta): Promise<boolean> {
  const updated = await UserModel.findOneAndUpdate(
    { _id: userId },
    { $inc: { failedLoginCount: 1 } },
    { returnDocument: 'after' },
  ).select('failedLoginCount');
  if (!updated || updated.failedLoginCount < LOGIN_MAX_FAILED_ATTEMPTS) return false;
  const lockedUntil = new Date(Date.now() + LOGIN_LOCKOUT_MINUTES * 60_000);
  await UserModel.updateOne(
    { _id: userId, failedLoginCount: { $gte: LOGIN_MAX_FAILED_ATTEMPTS } },
    { $set: { lockedUntil, failedLoginCount: 0 } },
  );
  await recordAudit(
    {
      action: 'auth.login_failed',
      success: false,
      actorId: String(userId),
      targetType: 'user',
      targetId: String(userId),
      metadata: { reason: 'account_locked', lockMinutes: LOGIN_LOCKOUT_MINUTES },
    },
    meta,
  );
  return true;
}

// ---- login / refresh / logout -----------------------------------------------------------------

export async function login(input: LoginBody, meta: RequestMeta): Promise<SessionResult> {
  const now = new Date();
  const user = await UserModel.findOne({ email: input.email }).select('+passwordHash');

  if (!user) {
    await verifyPassword(null, input.password); // equalize timing with the real path
    await recordAudit(
      { action: 'auth.login_failed', success: false, metadata: { reason: 'unknown_user' } },
      meta,
    );
    throw invalidCredentials();
  }

  if (user.lockedUntil && user.lockedUntil > now) {
    // Do not even check the password while locked, and do not extend the lock.
    await recordAudit(
      {
        action: 'auth.login_failed',
        success: false,
        actorId: String(user._id),
        targetType: 'user',
        targetId: String(user._id),
        metadata: { reason: 'locked' },
      },
      meta,
    );
    throw new TooManyRequestsError(
      (user.lockedUntil.getTime() - now.getTime()) / 1000,
      'Account temporarily locked. Try again later.',
      {
        code: ERROR_CODES.ACCOUNT_LOCKED,
      },
    );
  }

  const valid = await verifyPassword(user.passwordHash ?? null, input.password);
  if (!valid) {
    const locked = await registerFailedAttempt(user._id, meta);
    await recordAudit(
      {
        action: 'auth.login_failed',
        success: false,
        actorId: String(user._id),
        targetType: 'user',
        targetId: String(user._id),
        metadata: { reason: 'bad_password' },
      },
      meta,
    );
    if (locked)
      throw new TooManyRequestsError(
        LOGIN_LOCKOUT_MINUTES * 60,
        'Account temporarily locked. Try again later.',
        {
          code: ERROR_CODES.ACCOUNT_LOCKED,
        },
      );
    throw invalidCredentials();
  }

  if (user.status !== 'active') {
    await recordAudit(
      {
        action: 'auth.login_failed',
        success: false,
        actorId: String(user._id),
        targetType: 'user',
        targetId: String(user._id),
        metadata: { reason: `status_${user.status}` },
      },
      meta,
    );
    throw new ForbiddenError('This account is not active', { code: ERROR_CODES.ACCOUNT_DISABLED });
  }

  await UserModel.updateOne(
    { _id: user._id },
    { $set: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now } },
  );
  user.lastLoginAt = now;
  const result = await issueSession(user, meta);
  await recordAudit(
    {
      action: 'auth.login',
      actorId: String(user._id),
      targetType: 'user',
      targetId: String(user._id),
    },
    meta,
  );
  return result;
}

/**
 * Rotate a refresh token. The old token is marked used atomically, so of two concurrent
 * requests only one wins. Presenting an already-used token (replay/theft) revokes the family.
 */
export async function refresh(
  rawToken: string | undefined,
  meta: RequestMeta,
): Promise<SessionResult> {
  if (!rawToken) throw refreshInvalid();
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const outcome = await withTransaction(async (tx) => {
    const old = await RefreshTokenModel.findOneAndUpdate(
      { tokenHash, usedAt: null, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { returnDocument: 'before', session: tx.session },
    );
    if (!old) return null;
    const user = await UserModel.findById(old.userId).session(tx.session);
    if (!user || user.status !== 'active') {
      await revokeFamily(old.familyId, 'user_inactive', tx.session);
      return null;
    }
    return issueSession(user, meta, {
      familyId: old.familyId,
      familyExpiresAt: old.familyExpiresAt,
      session: tx.session,
    });
  });
  if (outcome) return outcome;

  // Not rotated. Was it a replay of a token that was already used?
  const existing = await RefreshTokenModel.findOne({ tokenHash });
  if (existing?.usedAt) {
    await revokeFamily(existing.familyId, 'reuse_detected');
    await recordAudit(
      {
        action: 'auth.refresh_reuse_detected',
        success: false,
        actorId: String(existing.userId),
        targetType: 'user',
        targetId: String(existing.userId),
        metadata: { familyId: existing.familyId },
      },
      meta,
    );
  }
  throw refreshInvalid();
}

/** Revoke the session of the presented refresh token. Idempotent: always succeeds. */
export async function logout(rawToken: string | undefined, meta: RequestMeta): Promise<void> {
  if (!rawToken) return;
  const token = await RefreshTokenModel.findOne({ tokenHash: hashToken(rawToken) });
  if (!token) return;
  const revoked = await revokeFamily(token.familyId, 'logout');
  if (revoked === 0) return; // already signed out: nothing new to audit
  await recordAudit(
    {
      action: 'auth.logout',
      actorId: String(token.userId),
      targetType: 'user',
      targetId: String(token.userId),
    },
    meta,
  );
}

export async function logoutAll(actor: Actor, meta: RequestMeta): Promise<void> {
  await revokeAllForUser(new Types.ObjectId(actor.id), 'logout_all');
  await recordAudit(
    { action: 'auth.logout_all', actorId: actor.id, targetType: 'user', targetId: actor.id },
    meta,
  );
}

export interface MeResult {
  user: PublicUser;
  permissions: Permission[];
  scope: RecordScope;
}

export async function me(actor: Actor): Promise<MeResult> {
  const user = await UserModel.findById(actor.id);
  if (!user) throw new UnauthorizedError();
  return {
    user: toPublicUser(user),
    permissions: permissionsFor(user.roles),
    scope: scopeFor(user.roles),
  };
}

// ---- password change / reset ------------------------------------------------------------------

export async function changePassword(
  actor: Actor,
  input: ChangePasswordBody,
  meta: RequestMeta,
): Promise<SessionResult> {
  const user = await UserModel.findById(actor.id).select('+passwordHash');
  if (!user) throw new UnauthorizedError();

  if (!(await verifyPassword(user.passwordHash ?? null, input.currentPassword))) {
    // A stolen access token must not allow unlimited guessing of the current password.
    await registerFailedAttempt(user._id, meta);
    throw new BadRequestError('Current password is incorrect', {
      code: ERROR_CODES.PASSWORD_INCORRECT,
    });
  }
  if (input.newPassword === input.currentPassword)
    throw new BadRequestError('New password must be different from the current one', {
      code: ERROR_CODES.VALIDATION_FAILED,
    });

  const passwordHash = await hashPassword(input.newPassword);
  const now = new Date();
  await withTransaction(async (tx) => {
    await UserModel.updateOne(
      { _id: user._id },
      { $set: { passwordHash, passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null } },
      { session: tx.session },
    );
    await revokeAllForUser(user._id, 'password_changed', tx.session);
    await recordAudit(
      {
        action: 'auth.password_changed',
        actorId: actor.id,
        targetType: 'user',
        targetId: actor.id,
      },
      meta,
      tx.session,
    );
  });
  // Every other device is signed out; this device continues with a fresh session.
  return issueSession(user, meta);
}

async function createPasswordToken(
  userId: Types.ObjectId,
  purpose: PasswordTokenPurpose,
  ttlMs: number,
  session?: ClientSession,
): Promise<string> {
  const token = generateOpaqueToken();
  // Only the newest link works.
  await PasswordTokenModel.deleteMany({ userId, purpose, usedAt: null }, { session });
  await PasswordTokenModel.create(
    [{ userId, purpose, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs) }],
    { session, ordered: true },
  );
  return token;
}

/** Used by user invites. Returns the raw token for the email. */
export function createInviteToken(
  userId: Types.ObjectId,
  session?: ClientSession,
): Promise<string> {
  return createPasswordToken(userId, 'invite', INVITE_TOKEN_TTL_HOURS * 3_600_000, session);
}

/** Always resolves the same way, whether or not the address belongs to an account. */
export async function forgotPassword(email: string, meta: RequestMeta): Promise<void> {
  const user = await UserModel.findOne({ email, status: { $in: ['active', 'invited'] } });
  if (!user) return;
  const token = await createPasswordToken(user._id, 'reset', RESET_TOKEN_TTL_MINUTES * 60_000);
  await recordAudit(
    {
      action: 'auth.password_reset_requested',
      actorId: String(user._id),
      targetType: 'user',
      targetId: String(user._id),
    },
    meta,
  );
  await sendEmailSafely(resetPasswordEmail(user.email, token));
}

export async function resetPassword(input: ResetPasswordBody, meta: RequestMeta): Promise<void> {
  const passwordHash = await hashPassword(input.newPassword);
  const now = new Date();
  await withTransaction(async (tx) => {
    // Atomic single use: only one request can flip usedAt from null.
    const token = await PasswordTokenModel.findOneAndUpdate(
      { tokenHash: hashToken(input.token), usedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { returnDocument: 'before', session: tx.session },
    );
    if (!token) throw resetInvalid();
    const user = await UserModel.findById(token.userId).session(tx.session);
    if (!user || user.status === 'inactive') throw resetInvalid();

    user.passwordHash = passwordHash;
    user.passwordChangedAt = now;
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    if (user.status === 'invited') user.status = 'active'; // proved they own the mailbox
    await user.save({ session: tx.session });
    await PasswordTokenModel.updateMany(
      { userId: user._id, usedAt: null },
      { $set: { usedAt: now } },
      { session: tx.session },
    );
    await revokeAllForUser(user._id, 'password_reset', tx.session);
    await recordAudit(
      {
        action: 'auth.password_reset',
        actorId: String(user._id),
        targetType: 'user',
        targetId: String(user._id),
        metadata: { purpose: token.purpose },
      },
      meta,
      tx.session,
    );
  });
}
