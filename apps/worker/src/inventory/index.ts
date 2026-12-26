import mongoose from 'mongoose';
import type { WorkerConfig } from '../config';
import { HoldExpiryJob, releaseExpiredHolds } from './hold-expiry';
import type { HoldExpiryLogger } from './hold-expiry';

export * from './hold-expiry';

/** Build the expired-hold job on the worker's open MongoDB connection. */
export function createHoldExpiryJob(config: WorkerConfig, log: HoldExpiryLogger): HoldExpiryJob {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB connection is not open');
  const client = mongoose.connection.getClient();
  return new HoldExpiryJob({
    release: (now) => releaseExpiredHolds(client, db, now, config.HOLD_EXPIRY_BATCH_SIZE),
    intervalMs: config.HOLD_EXPIRY_INTERVAL_MS,
    log,
  });
}
