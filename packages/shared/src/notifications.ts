/** In-app notifications. Each belongs to one user; nobody else can read it. */
import { z } from 'zod';
import { ObjectIdSchema } from './auth';
import { paginatedSchema } from './pagination';
import { RuleFallbackSchema } from './source-rules';

export const NOTIFICATION_TYPES = ['lead.assigned', 'lead.rule_fallback'] as const;
export const NOTIFICATION_RETENTION_DAYS = 90;

export const NotificationSchema = z.object({
  id: z.string(),
  type: z.enum(NOTIFICATION_TYPES),
  /** Null when it is about several leads. */
  leadId: z.string().nullable(),
  /** Null when the reader may not (or no longer) see the lead. */
  leadName: z.string().nullable(),
  count: z.number(),
  sourceName: z.string().nullable(),
  /** The agent who could not take the lead (rule_fallback). */
  agentName: z.string().nullable(),
  fallback: RuleFallbackSchema.nullable(),
  read: z.boolean(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationListSchema = paginatedSchema(NotificationSchema).extend({
  unread: z.number(),
});
export type NotificationList = z.infer<typeof NotificationListSchema>;

/** Leave `ids` out to mark everything as read. */
export const MarkReadBodySchema = z.object({
  ids: z.array(ObjectIdSchema).min(1).max(100).optional(),
});
export type MarkReadBody = z.infer<typeof MarkReadBodySchema>;
