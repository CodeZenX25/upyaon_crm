import mongoose, { Schema } from 'mongoose';
import type { Types } from 'mongoose';
import { AUDIT_ACTIONS } from '@re-crm/shared';
import type { AuditAction } from '@re-crm/shared';
import { baseSchemaOptions } from '../lib/base-schema';

/**
 * AuditLog: append-only record of sensitive actions. Updates and deletes are blocked at the
 * schema level. `metadata` must never hold passwords, tokens, emails or phone numbers
 * (recordAudit strips such keys).
 * Indexes:
 *  - { createdAt: -1 }: recent activity
 *  - { actorId, createdAt: -1 }: what did this user do
 *  - { targetType, targetId, createdAt: -1 }: history of one record
 *  - { action, createdAt: -1 }: e.g. all failed logins
 */
export interface AuditLogDoc {
  actorId?: Types.ObjectId | null;
  action: AuditAction;
  success: boolean;
  targetType?: string | null;
  targetId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown> | null;
}

const auditLogSchema = new Schema<AuditLogDoc>(
  {
    actorId: { type: Schema.Types.ObjectId, default: null },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    success: { type: Boolean, required: true, default: true },
    targetType: { type: String, default: null, maxlength: 50 },
    targetId: { type: String, default: null, maxlength: 64 },
    ip: { type: String, default: null, maxlength: 64 },
    userAgent: { type: String, default: null, maxlength: 300 },
    requestId: { type: String, default: null, maxlength: 64 },
    metadata: { type: Schema.Types.Mixed, default: null },
  },
  {
    ...baseSchemaOptions,
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'auditlogs',
  },
);
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

const IMMUTABLE_HOOKS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;
for (const hook of IMMUTABLE_HOOKS) {
  auditLogSchema.pre(hook, function () {
    throw new Error('AuditLog is append-only');
  });
}
auditLogSchema.pre('save', function () {
  if (!this.isNew) throw new Error('AuditLog is append-only');
});

export const AuditLogModel =
  (mongoose.models.AuditLog as mongoose.Model<AuditLogDoc> | undefined) ??
  mongoose.model<AuditLogDoc>('AuditLog', auditLogSchema);
