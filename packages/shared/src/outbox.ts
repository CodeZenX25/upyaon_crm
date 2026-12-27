import { z } from 'zod';

/** Domain events that flow through the internal event layer. Extend as features arrive. */
export const DOMAIN_EVENT_TYPES = [
  'lead.created',
  'lead.stageChanged',
  'booking.created',
  'meta.leadgenReceived',
  'integration.tokenAlert',
] as const;
export const DomainEventTypeSchema = z.enum(DOMAIN_EVENT_TYPES);
export type DomainEventType = z.infer<typeof DomainEventTypeSchema>;

/** External systems an outbox event talks to. `meta_leadgen` = fetch the lead from the Graph API. */
export const OUTBOX_DESTINATIONS = [
  'meta_capi',
  'meta_leadgen',
  'whatsapp',
  'email',
  'internal',
] as const;
export const OutboxDestinationSchema = z.enum(OUTBOX_DESTINATIONS);
export type OutboxDestination = z.infer<typeof OutboxDestinationSchema>;

export const OUTBOX_STATUSES = ['pending', 'processing', 'done', 'failed'] as const;
export const OutboxStatusSchema = z.enum(OUTBOX_STATUSES);
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;

export const OUTBOX_COLLECTION_NAME = 'outboxevents';
export const OUTBOX_DEFAULT_MAX_ATTEMPTS = 8;
/** Finished (done) events are deleted by a partial TTL index after this many seconds. */
export const OUTBOX_DONE_RETENTION_SECONDS = 30 * 24 * 60 * 60;

/** Shape of an OutboxEvent document (without _id). Shared by the API writer and worker consumer. */
export const OutboxEventFieldsSchema = z.object({
  type: DomainEventTypeSchema,
  destination: OutboxDestinationSchema,
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
  /** Keep payloads minimal (ids, stage names). Never put raw phone/email here. */
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatusSchema,
  attempts: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  nextAttemptAt: z.date(),
  lockedUntil: z.date().nullable(),
  lockedBy: z.string().nullable(),
  lastError: z.string().nullable(),
  processedAt: z.date().nullable(),
  dedupeKey: z.string().min(1),
  correlationId: z.string().optional(),
  createdAt: z.date().optional(),
  updatedAt: z.date().optional(),
});
export type OutboxEventFields = z.infer<typeof OutboxEventFieldsSchema>;
