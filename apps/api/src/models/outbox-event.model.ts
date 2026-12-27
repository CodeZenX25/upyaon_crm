import mongoose, { Schema } from 'mongoose';
import {
  DOMAIN_EVENT_TYPES,
  OUTBOX_COLLECTION_NAME,
  OUTBOX_DESTINATIONS,
  OUTBOX_DONE_RETENTION_SECONDS,
  OUTBOX_STATUSES,
} from '@re-crm/shared';
import type { OutboxEventFields } from '@re-crm/shared';
import { baseSchemaOptions } from '../lib/base-schema';

/**
 * OutboxEvent: one row per (domain event x external destination), written in the SAME
 * transaction as the business data. The worker delivers it with retries and backoff.
 * Indexes:
 *  - { status, nextAttemptAt }          worker claim query for pending events
 *  - { status, lockedUntil }            worker reclaim of events whose lock expired (crash)
 *  - { destination, status, updatedAt }  failed jobs of one integration, newest first
 *  - { dedupeKey } UNIQUE               the same event is never enqueued twice
 *  - { aggregateType, aggregateId }     "what was sent for lead X?"
 *  - { processedAt } partial TTL        finished events are deleted after the retention period
 */
const outboxEventSchema = new Schema<OutboxEventFields>(
  {
    type: { type: String, enum: DOMAIN_EVENT_TYPES, required: true },
    destination: { type: String, enum: OUTBOX_DESTINATIONS, required: true },
    aggregateType: { type: String, required: true },
    aggregateId: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true, default: {} },
    status: { type: String, enum: OUTBOX_STATUSES, required: true, default: 'pending' },
    attempts: { type: Number, required: true, default: 0, min: 0 },
    maxAttempts: { type: Number, required: true, min: 1 },
    nextAttemptAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    lastError: { type: String, default: null },
    processedAt: { type: Date, default: null },
    dedupeKey: { type: String, required: true },
    correlationId: { type: String },
  },
  { ...baseSchemaOptions, collection: OUTBOX_COLLECTION_NAME },
);
outboxEventSchema.index({ status: 1, nextAttemptAt: 1 });
outboxEventSchema.index({ status: 1, lockedUntil: 1 });
outboxEventSchema.index({ destination: 1, status: 1, updatedAt: -1 });
outboxEventSchema.index({ dedupeKey: 1 }, { unique: true });
outboxEventSchema.index({ aggregateType: 1, aggregateId: 1 });
outboxEventSchema.index(
  { processedAt: 1 },
  {
    expireAfterSeconds: OUTBOX_DONE_RETENTION_SECONDS,
    partialFilterExpression: { status: 'done' },
  },
);

export const OutboxEventModel =
  (mongoose.models.OutboxEvent as mongoose.Model<OutboxEventFields> | undefined) ??
  mongoose.model<OutboxEventFields>('OutboxEvent', outboxEventSchema);
