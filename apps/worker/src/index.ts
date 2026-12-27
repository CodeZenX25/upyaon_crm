import {
  connectDb,
  disconnectDb,
  loadConfigForWorker,
  missingMetaConfig,
} from '@re-crm/api/worker';
import { loadWorkerConfig } from './config';
import { createLogger } from './logger';
import { createHoldExpiryJob } from './inventory';
import { createMetaMaintenanceJob, registerMetaHandlers } from './meta';
import { createOutboxConsumer } from './outbox';

// Validates config, connects, and runs the outbox consumer plus the scheduled jobs.
// Handlers for Meta CAPI / WhatsApp are registered in later steps.
async function main(): Promise<void> {
  const config = loadWorkerConfig();
  loadConfigForWorker(); // the api services this process runs read their own settings
  const log = createLogger(config.LOG_LEVEL);
  await connectDb();
  log.info('connected to MongoDB, waiting for jobs');

  const consumer = createOutboxConsumer(config, log);
  registerMetaHandlers(consumer);
  consumer.start();
  log.info({ destinations: consumer.handledDestinations }, 'outbox consumer started');

  const holdExpiry = createHoldExpiryJob(config, log);
  holdExpiry.start();
  log.info({ everyMs: config.HOLD_EXPIRY_INTERVAL_MS }, 'unit hold expiry job started');

  const missing = missingMetaConfig();
  if (missing.length > 0) log.warn({ missing }, 'Meta lead ads are not configured');
  const metaMaintenance = createMetaMaintenanceJob(config, log);
  metaMaintenance.start();

  const shutdown = async (): Promise<void> => {
    await consumer.stop();
    await holdExpiry.stop();
    await metaMaintenance.stop();
    await disconnectDb();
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
