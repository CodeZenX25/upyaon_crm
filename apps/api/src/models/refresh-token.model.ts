import mongoose, { Schema } from 'mongoose';
import type { Types } from 'mongoose';
import { baseSchemaOptions } from '../lib/base-schema';

/**
 * RefreshToken: one row per issued refresh token. Rotation creates a new row in the same
 * `familyId` (one family = one login on one device) and marks the old row `usedAt`.
 * Presenting a token whose `usedAt` is set means it was stolen or replayed: the whole family is revoked.
 * Only the SHA-256 hash of the token is stored.
 * Indexes:
 *  - { tokenHash } UNIQUE: lookup
 *  - { familyId }: revoke a family
 *  - { userId, revokedAt }: revoke all of a user's sessions
 *  - { expiresAt } TTL: expired rows are removed by MongoDB
 */
export interface RefreshTokenDoc {
  userId: Types.ObjectId;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  /** Hard cap for the whole family (sliding renewals never exceed it). */
  familyExpiresAt: Date;
  usedAt?: Date | null;
  revokedAt?: Date | null;
  revokedReason?: string | null;
  userAgent?: string | null;
  ip?: string | null;
}

const refreshTokenSchema = new Schema<RefreshTokenDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    familyId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    familyExpiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null, maxlength: 50 },
    userAgent: { type: String, default: null, maxlength: 300 },
    ip: { type: String, default: null, maxlength: 64 },
  },
  { ...baseSchemaOptions, collection: 'refreshtokens' },
);
refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
refreshTokenSchema.index({ familyId: 1 });
refreshTokenSchema.index({ userId: 1, revokedAt: 1 });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshTokenModel =
  (mongoose.models.RefreshToken as mongoose.Model<RefreshTokenDoc> | undefined) ??
  mongoose.model<RefreshTokenDoc>('RefreshToken', refreshTokenSchema);
