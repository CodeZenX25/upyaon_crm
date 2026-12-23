import mongoose from 'mongoose';
import { loadWorkerConfig } from './config';

// Foundation only: validates config, connects, and idles until job processing
// (Agenda + transactional outbox) is added in a later step.
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  console.log('[worker] connected to MongoDB, waiting for jobs');

  const shutdown = async (): Promise<void> => {
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  setInterval(() => undefined, 1 << 30);
}

main().catch((err: unknown) => {
  console.error('[worker] fatal:', err instanceof Error ? err.message : 'unknown error');
  process.exit(1);
});
