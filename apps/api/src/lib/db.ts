import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import { getConfig } from '../config';
import { logger } from './logger';

/**
 * Connection manager.
 * The promise is cached on `globalThis`, so Next.js hot reload (which re-evaluates
 * modules) and serverless-style warm invocations reuse ONE connection instead of
 * opening a new pool each time. Concurrent callers share the same in-flight connect.
 */
const globalForDb = globalThis as unknown as { __mongoose?: Promise<typeof mongoose> };

export function connectDb(): Promise<typeof mongoose> {
  if (!globalForDb.__mongoose) {
    const attempt = mongoose
      .connect(getConfig().MONGODB_URI, {
        serverSelectionTimeoutMS: 2000,
        maxPoolSize: 10,
        autoIndex: getConfig().NODE_ENV !== 'production',
      })
      .catch((err: unknown) => {
        logger.warn(
          { errorName: err instanceof Error ? err.name : 'unknown' },
          'database connect failed',
        );
        // Do not cache the failure: a later request may succeed.
        globalForDb.__mongoose = undefined;
        throw err;
      });
    globalForDb.__mongoose = attempt;
  }
  return globalForDb.__mongoose;
}

export async function disconnectDb(): Promise<void> {
  globalForDb.__mongoose = undefined;
  await mongoose.disconnect();
}

/** Resolves true if the database answers a ping within the timeout. */
export async function pingDb(timeoutMs = 2500): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const m = await connectDb();
    const db = m.connection.db;
    if (!db) return false;
    await Promise.race([
      db.admin().ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('ping timeout')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface TxContext {
  session: ClientSession;
  /**
   * Run `fn` only after the transaction COMMITS (e.g. publish in-process events,
   * send websocket pings). Never runs if the transaction rolls back. Errors are logged, not thrown.
   */
  afterCommit(fn: () => void | Promise<void>): void;
}

/**
 * Run `fn` in a MongoDB transaction (requires a replica set). The callback may be
 * retried by the driver on transient errors, so keep it free of external side effects:
 * use `tx.afterCommit` for those. Always pass `tx.session` to every query in the callback.
 */
export async function withTransaction<T>(fn: (tx: TxContext) => Promise<T>): Promise<T> {
  await connectDb();
  const session = await mongoose.startSession();
  let hooks: Array<() => void | Promise<void>> = [];
  let result!: T;
  try {
    await session.withTransaction(async () => {
      hooks = []; // reset on every retry attempt
      result = await fn({ session, afterCommit: (h) => void hooks.push(h) });
    });
  } finally {
    await session.endSession();
  }
  for (const hook of hooks) {
    try {
      await hook();
    } catch (err) {
      logger.error(
        { errorName: err instanceof Error ? err.name : 'unknown' },
        'afterCommit hook failed',
      );
    }
  }
  return result;
}
