import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { META_EVENT_STATUSES } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * WebhookEvent: every leadgen notification, once per Meta lead id. Holds ids only, no personal data
 * (the answers are fetched later). Retries and failures live on its outbox job, not here, so there
 * is one source of truth for the queue. `origin: reconciliation` = Meta never told us; the daily
 * check found the lead.
 * Indexes: { leadgenId } UNIQUE (idempotency), { receivedAt: -1 } (last event).
 */
export interface WebhookEventDoc {
  leadgenId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
  /** When the person sent the form, according to the notification. */
  occurredAt: Date | null;
  receivedAt: Date;
  origin: 'webhook' | 'reconciliation';
  /** How many times the notification was delivered. */
  deliveries: number;
  status: (typeof META_EVENT_STATUSES)[number];
  processedAt: Date | null;
  leadId: Types.ObjectId | null;
}

const schema = createBaseSchema<WebhookEventDoc>(
  {
    leadgenId: { type: String, required: true, match: /^\d{1,40}$/ },
    pageId: { type: String, required: true, match: /^\d{1,40}$/ },
    formId: { type: String, default: null, maxlength: 40 },
    adId: { type: String, default: null, maxlength: 40 },
    occurredAt: { type: Date, default: null },
    receivedAt: { type: Date, required: true },
    origin: { type: String, enum: ['webhook', 'reconciliation'], required: true },
    deliveries: { type: Number, default: 1 },
    status: { type: String, enum: META_EVENT_STATUSES, default: 'received' },
    processedAt: { type: Date, default: null },
    leadId: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'webhookevents' },
);
schema.index({ leadgenId: 1 }, { unique: true });
schema.index({ receivedAt: -1 });

export const WebhookEventModel =
  (mongoose.models.WebhookEvent as mongoose.Model<WebhookEventDoc> | undefined) ??
  mongoose.model<WebhookEventDoc>('WebhookEvent', schema);
