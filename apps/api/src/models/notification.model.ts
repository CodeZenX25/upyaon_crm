import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { NOTIFICATION_RETENTION_DAYS, NOTIFICATION_TYPES, RULE_FALLBACKS } from '@re-crm/shared';
import type { Notification, RuleFallback } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * Notification: something one user should know, shown inside the app. Holds ids only: names are
 * looked up when it is read, so it never shows a lead the reader can no longer see.
 * Indexes:
 *  - { userId, createdAt: -1 }: my list
 *  - { userId, readAt }: my unread count
 *  - { createdAt } TTL: deleted after NOTIFICATION_RETENTION_DAYS
 */
export interface NotificationDoc {
  userId: Types.ObjectId;
  type: Notification['type'];
  leadId: Types.ObjectId | null;
  count: number;
  ruleId: string | null;
  sourceName: string | null;
  agentId: Types.ObjectId | null;
  fallback: RuleFallback | null;
  readAt: Date | null;
}

const objectId = mongoose.Schema.Types.ObjectId;
const schema = createBaseSchema<NotificationDoc>(
  {
    userId: { type: objectId, required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    leadId: { type: objectId, default: null },
    count: { type: Number, default: 1, min: 1 },
    ruleId: { type: String, default: null, maxlength: 100 },
    sourceName: { type: String, default: null, maxlength: 200 },
    agentId: { type: objectId, default: null },
    fallback: { type: String, enum: [...RULE_FALLBACKS, null], default: null },
    readAt: { type: Date, default: null },
  },
  { collection: 'notifications' },
);
schema.index({ userId: 1, createdAt: -1 });
schema.index({ userId: 1, readAt: 1 });
schema.index({ createdAt: 1 }, { expireAfterSeconds: NOTIFICATION_RETENTION_DAYS * 86_400 });

export const NotificationModel =
  (mongoose.models.Notification as mongoose.Model<NotificationDoc> | undefined) ??
  mongoose.model<NotificationDoc>('Notification', schema);
