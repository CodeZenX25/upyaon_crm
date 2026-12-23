import type { OutboxDestination } from '@re-crm/shared';
import { getConfig } from '../config';
import type { TxContext } from '../lib/db';
import { OutboxEventModel } from '../models/outbox-event.model';
import type { DomainEvent } from './domain-event';
import { eventBus } from './event-bus';

export interface PublishOptions {
  /** External systems that must receive this event. Empty = internal listeners only. */
  destinations?: readonly OutboxDestination[];
  /** Overrides the default per-event de-duplication key (the event id). */
  dedupeKey?: string;
  maxAttempts?: number;
  /** Delay first delivery (ms). */
  delayMs?: number;
}

/**
 * Write outbox rows for `event` using the caller's transaction session, so they commit
 * or roll back together with the business data. Safe to call twice for the same event
 * (upsert on dedupeKey, which never aborts the transaction like a duplicate-key insert would).
 */
export async function enqueueOutbox(
  tx: Pick<TxContext, 'session'>,
  event: DomainEvent,
  opts: PublishOptions,
): Promise<void> {
  const base = opts.dedupeKey ?? event.id;
  const nextAttemptAt = new Date(Date.now() + (opts.delayMs ?? 0));
  for (const destination of opts.destinations ?? []) {
    const dedupeKey = `${base}:${destination}`;
    await OutboxEventModel.updateOne(
      { dedupeKey },
      {
        $setOnInsert: {
          type: event.type,
          destination,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          payload: event.payload,
          status: 'pending',
          attempts: 0,
          maxAttempts: opts.maxAttempts ?? getConfig().OUTBOX_MAX_ATTEMPTS,
          nextAttemptAt,
          lockedUntil: null,
          lockedBy: null,
          lastError: null,
          processedAt: null,
          dedupeKey,
          correlationId: event.correlationId,
        },
      },
      { upsert: true, session: tx.session },
    );
  }
}

/**
 * The one call a service makes to announce a domain event, inside `withTransaction`:
 *   1. outbox rows (external systems) are written in the same transaction
 *   2. in-process listeners run only AFTER the transaction commits
 */
export async function publishDomainEvent(
  tx: TxContext,
  event: DomainEvent,
  opts: PublishOptions = {},
): Promise<void> {
  await enqueueOutbox(tx, event, opts);
  tx.afterCommit(() => eventBus.emit(event));
}
