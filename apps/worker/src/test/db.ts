import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { inject } from 'vitest';
import { OUTBOX_COLLECTION_NAME } from '@re-crm/shared';
import type { OutboxDoc } from '../outbox/consumer';

/** Connect to a fresh database on the shared in-memory server; returns the outbox collection. */
export async function openTestDb() {
  const uri = inject('mongoUri').replace('/?', `/t_${randomUUID().replace(/-/g, '')}?`);
  await mongoose.connect(uri);
  return mongoose.connection.collection<OutboxDoc>(OUTBOX_COLLECTION_NAME);
}

export async function closeTestDb(): Promise<void> {
  await mongoose.disconnect();
}

let seq = 0;
/** Build an outbox document the way the API writes it. */
export function makeEvent(over: Partial<Omit<OutboxDoc, '_id'>> = {}): Omit<OutboxDoc, '_id'> {
  seq += 1;
  const now = new Date();
  return {
    type: 'lead.created',
    destination: 'meta_capi',
    aggregateType: 'lead',
    aggregateId: `lead-${seq}`,
    payload: { leadId: `lead-${seq}` },
    status: 'pending',
    attempts: 0,
    maxAttempts: 3,
    nextAttemptAt: new Date(now.getTime() - 1000),
    lockedUntil: null,
    lockedBy: null,
    lastError: null,
    processedAt: null,
    dedupeKey: `dedupe-${seq}-${randomUUID()}`,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}
