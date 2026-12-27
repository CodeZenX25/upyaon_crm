import mongoose from 'mongoose';
import { OUTBOX_COLLECTION_NAME } from '@re-crm/shared';
import type { WorkerConfig } from '../config';
import { OutboxConsumer } from './consumer';
import type { OutboxDoc, OutboxLogger } from './consumer';

export * from './backoff';
export * from './consumer';

/** Build the consumer from config. Handlers are registered by the caller. */
export function createOutboxConsumer(config: WorkerConfig, log: OutboxLogger): OutboxConsumer {
  return new OutboxConsumer({
    collection: mongoose.connection.collection<OutboxDoc>(OUTBOX_COLLECTION_NAME),
    log,
    pollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
    lockMs: config.OUTBOX_LOCK_MS,
    backoffBaseMs: config.OUTBOX_BACKOFF_BASE_MS,
    backoffCapMs: config.OUTBOX_BACKOFF_CAP_MS,
  });
}
