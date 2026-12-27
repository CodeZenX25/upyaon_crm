import {
  MetaGraphError,
  MetaLeadJobError,
  deliverTokenAlert,
  processLeadgenJob,
  runDueReconciliations,
  runDueTokenChecks,
} from '@re-crm/api/worker';
import type { WorkerConfig } from '../config';
import { IntervalJob } from '../interval-job';
import { PermanentOutboxError, RetryLaterOutboxError } from '../outbox';
import type { OutboxConsumer, OutboxLogger } from '../outbox';

/** Tell the outbox what a failed lead job means: wait, give up, or (anything else) back off. */
export function toOutboxError(err: unknown): unknown {
  if (err instanceof MetaGraphError && err.kind === 'RATE_LIMITED')
    return new RetryLaterOutboxError(err.message, err.retryAfterMs ?? 0);
  if (err instanceof MetaLeadJobError && err.permanent)
    return new PermanentOutboxError(err.message);
  return err;
}

export function registerMetaHandlers(consumer: OutboxConsumer): void {
  consumer.register('meta_leadgen', async (event) => {
    try {
      await processLeadgenJob(event.aggregateId);
    } catch (err) {
      throw toOutboxError(err);
    }
  });
  consumer.register('email', async (event) => {
    if (event.type !== 'integration.tokenAlert')
      throw new PermanentOutboxError(`no email for ${event.type}`);
    await deliverTokenAlert(event.payload);
  });
}

export function createMetaMaintenanceJob(config: WorkerConfig, log: OutboxLogger): IntervalJob {
  return new IntervalJob({
    intervalMs: config.META_MAINTENANCE_INTERVAL_MS,
    run: async (now) => {
      await runDueTokenChecks(now);
      await runDueReconciliations(now);
    },
    onError: (err) =>
      log.error(
        { errorName: err instanceof Error ? err.name : 'unknown' },
        'Meta maintenance failed, will retry',
      ),
  });
}
