import mongoose from 'mongoose';
import { loadWorkerConfig } from './config';
import { createLogger } from './logger';
import { createOutboxConsumer } from './outbox';

// Foundation: validates config, connects, and runs the outbox consumer skeleton.
// Handlers for Meta CAPI / WhatsApp / email are registered in later steps.
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const log = createLogger(config.LOG_LEVEL);
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  log.info('connected to MongoDB, waiting for jobs');

  const consumer = createOutboxConsumer(config, log);
  consumer.start();
  log.info({ destinations: consumer.handledDestinations }, 'outbox consumer started');

  const shutdown = async (): Promise<void> => {
    await consumer.stop();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  createLogger('error').error(
    { errorName: err instanceof Error ? err.name : 'unknown' },
    'worker fatal',
  );
  process.exit(1);
});
