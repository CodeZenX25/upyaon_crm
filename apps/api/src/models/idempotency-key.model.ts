import mongoose, { Schema } from 'mongoose';
import { baseSchemaOptions } from '../lib/base-schema';

/**
 * IdempotencyKey: remembers webhook/POST requests already handled.
 * Indexes:
 *  - { scope, key } UNIQUE: the atomic "first request wins" lock
 *  - { expiresAt } TTL (expireAfterSeconds: 0): Mongo deletes expired keys automatically
 */
export interface IdempotencyKeyDoc {
  scope: string;
  key: string;
  requestHash: string;
  status: 'processing' | 'completed';
  lockedUntil: Date;
  response?: { status?: number; data?: unknown };
  expiresAt: Date;
}

const idempotencyKeySchema = new Schema<IdempotencyKeyDoc>(
  {
    scope: { type: String, required: true, maxlength: 100 },
    key: { type: String, required: true, maxlength: 200 },
    requestHash: { type: String, required: true },
    status: { type: String, enum: ['processing', 'completed'], required: true },
    lockedUntil: { type: Date, required: true },
    response: {
      status: { type: Number },
      data: { type: Schema.Types.Mixed },
    },
    expiresAt: { type: Date, required: true },
  },
  { ...baseSchemaOptions, collection: 'idempotencykeys' },
);
idempotencyKeySchema.index({ scope: 1, key: 1 }, { unique: true });
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IdempotencyKeyModel =
  (mongoose.models.IdempotencyKey as mongoose.Model<IdempotencyKeyDoc> | undefined) ??
  mongoose.model<IdempotencyKeyDoc>('IdempotencyKey', idempotencyKeySchema);
