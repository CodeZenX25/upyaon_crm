import mongoose, { Schema } from 'mongoose';
import type { Types } from 'mongoose';
import { baseSchemaOptions } from '../lib/base-schema';

export const PASSWORD_TOKEN_PURPOSES = ['reset', 'invite'] as const;
export type PasswordTokenPurpose = (typeof PASSWORD_TOKEN_PURPOSES)[number];

/**
 * PasswordToken: single-use token for "forgot password" and "accept invite". Only the SHA-256
 * hash is stored; the raw token exists only in the email.
 * Indexes:
 *  - { tokenHash } UNIQUE
 *  - { userId, purpose }: invalidate older tokens when a new one is issued
 *  - { expiresAt } TTL
 */
export interface PasswordTokenDoc {
  userId: Types.ObjectId;
  tokenHash: string;
  purpose: PasswordTokenPurpose;
  expiresAt: Date;
  usedAt?: Date | null;
}

const passwordTokenSchema = new Schema<PasswordTokenDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    tokenHash: { type: String, required: true },
    purpose: { type: String, enum: PASSWORD_TOKEN_PURPOSES, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { ...baseSchemaOptions, collection: 'passwordtokens' },
);
passwordTokenSchema.index({ tokenHash: 1 }, { unique: true });
passwordTokenSchema.index({ userId: 1, purpose: 1 });
passwordTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PasswordTokenModel =
  (mongoose.models.PasswordToken as mongoose.Model<PasswordTokenDoc> | undefined) ??
  mongoose.model<PasswordTokenDoc>('PasswordToken', passwordTokenSchema);
