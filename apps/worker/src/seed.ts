import mongoose from 'mongoose';
import { loadWorkerConfig } from './config';

// Placeholder: there are no business models yet. Later steps add idempotent seeds here.
async function seed(): Promise<void> {
  const config = loadWorkerConfig();
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  console.log('[seed] database reachable; nothing to seed yet');
  await mongoose.disconnect();
}

seed().catch((err: unknown) => {
  console.error('[seed] failed:', err instanceof Error ? err.message : 'unknown error');
  process.exit(1);
});
