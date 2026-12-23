import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { resetConfigCache } from '../config';
import { connectDb, disconnectDb } from '../lib/db';

/** URI of the shared test replica set with a unique database name per call. */
export function uniqueDbUri(): string {
  const base = inject('mongoUri');
  return base.replace('/?', `/t_${randomUUID().replace(/-/g, '')}?`);
}

/** Point the app at a fresh database and connect. Call in beforeAll; pair with `closeTestDb`. */
export async function openTestDb(): Promise<void> {
  await disconnectDb();
  process.env.MONGODB_URI = uniqueDbUri();
  resetConfigCache();
  await connectDb();
}

export async function closeTestDb(): Promise<void> {
  await disconnectDb();
}
