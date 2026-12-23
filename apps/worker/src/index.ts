import mongoose from 'mongoose';
import { loadWorkerConfig } from './config';
import { createLogger } from './logger';

// Foundation only: validates config, connects, and idles until job processing
// (Agenda + transactional outbox) is added in a later step.
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const log = createLogger(config.LOG_LEVEL);
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  log.info('connected to MongoDB, waiting for jobs');

  const shutdown = async (): Promise<void> => {
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  setInterval(() => undefined, 1 << 30);
}

main().catch((err: unknown) => {
  createLogger('error').error(
    { errorName: err instanceof Error ? err.name : 'unknown' },
    'worker fatal',
  );
  process.exit(1);
});
