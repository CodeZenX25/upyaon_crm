import mongoose from 'mongoose';
import { getConfig } from '../config';
import { logger } from './logger';

const globalForDb = globalThis as unknown as { __mongoose?: Promise<typeof mongoose> };

/** Cached connection (survives Next.js dev HMR). */
export function connectDb(): Promise<typeof mongoose> {
  if (!globalForDb.__mongoose) {
    const attempt = mongoose
      .connect(getConfig().MONGODB_URI, { serverSelectionTimeoutMS: 2000 })
      .catch((err: unknown) => {
        logger.warn(
          { errorName: err instanceof Error ? err.name : 'unknown' },
          'database connect failed',
        );
        // Allow a later request to retry instead of caching the failure.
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
