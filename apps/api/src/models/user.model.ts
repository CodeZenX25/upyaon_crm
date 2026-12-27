import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { ROLES, USER_STATUSES } from '@re-crm/shared';
import type { Role, UserStatus } from '@re-crm/shared';
import { baseSchemaOptions, createBaseSchema } from '../lib/base-schema';

/**
 * User. Users are deactivated (status = inactive), never hard-deleted, so audit trails keep
 * pointing at a real record.
 * Indexes:
 *  - { email } UNIQUE: login lookup + duplicate protection (stored lower-cased)
 *  - { phone } UNIQUE, partial (only when a phone is set): E.164 numbers are unique per user
 *  - { teamId, status }: team listings for managers
 *  - { status, createdAt: -1 }: admin user list
 */
export interface UserDoc {
  name: string;
  email: string;
  phone?: string | null;
  /** argon2id hash. `select: false`: never loaded unless a query asks for `+passwordHash`. */
  passwordHash?: string | null;
  roles: Role[];
  status: UserStatus;
  teamId?: Types.ObjectId | null;
  /** While this is in the future the person gets no automatic leads. */
  onLeaveUntil?: Date | null;
  lastLoginAt?: Date | null;
  failedLoginCount: number;
  lockedUntil?: Date | null;
  /** Access tokens issued before this moment are rejected. */
  passwordChangedAt?: Date | null;
}

const userSchema = createBaseSchema<UserDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    phone: { type: String, default: null, match: /^\+[1-9]\d{7,14}$/ },
    passwordHash: { type: String, default: null, select: false },
    roles: {
      type: [{ type: String, enum: ROLES }],
      validate: [(v: string[]) => v.length > 0, 'at least one role is required'],
    },
    status: { type: String, enum: USER_STATUSES, required: true, default: 'active' },
    teamId: { type: mongoose.Schema.Types.ObjectId, default: null },
    onLeaveUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    failedLoginCount: { type: Number, default: 0, min: 0 },
    lockedUntil: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },
  },
  {
    collection: 'users',
    toJSON: {
      ...baseSchemaOptions.toJSON,
      transform(_doc: unknown, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        for (const k of ['_id', '__v', 'passwordHash', 'failedLoginCount', 'lockedUntil'])
          delete ret[k];
        return ret;
      },
    },
  },
);
userSchema.index({ email: 1 }, { unique: true });
userSchema.index(
  { phone: 1 },
  { unique: true, partialFilterExpression: { phone: { $type: 'string' } } },
);
userSchema.index({ teamId: 1, status: 1 });
userSchema.index({ status: 1, createdAt: -1 });

export const UserModel =
  (mongoose.models.User as mongoose.Model<UserDoc> | undefined) ??
  mongoose.model<UserDoc>('User', userSchema);
