/** Daily comparison of Meta's lead list with the CRM. Whatever is missing is queued for import. */
import { withTransaction } from '../../lib/db';
import { getConfig } from '../../config';
import { logger } from '../../lib/logger';
import { MetaConnectionModel } from '../../models/meta-connection.model';
import { MetaSyncRunModel } from '../../models/meta-sync-run.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { WebhookEventModel } from '../../models/webhook-event.model';
import { markTokenInvalid, tokenOf } from './connection.service';
import type { ConnectionRow } from './connection.service';
import { rememberForm } from './form.service';
import { MetaGraphError, listFormLeads, listForms } from './graph';
import { requeueFailedJobs } from './jobs.service';
import { enqueueLeadgenJob, findImported, receiveLeadgen } from './leadgen.service';
import type { LeadgenRef } from './leadgen.service';

const HOUR = 3_600_000;
/** Leads older than this are not looked for, however long the worker was down. */
const MAX_LOOKBACK_MS = 90 * 24 * HOUR;

/** Queue the leads of one page of results that the CRM does not have. Returns how many. */
async function queueMissing(refs: LeadgenRef[]): Promise<number> {
  const ids = refs.map((r) => r.leadgenId);
  const imported = await findImported(ids);
  const events = await WebhookEventModel.find({ leadgenId: { $in: ids } })
    .select('leadgenId status')
    .lean();
  const eventOf = new Map(events.map((e) => [e.leadgenId, e.status]));
  const absent = refs.filter((r) => !imported.has(r.leadgenId));

  const unseen = absent.filter((r) => !eventOf.has(r.leadgenId));
  let queued = (await receiveLeadgen(unseen, 'reconciliation')).stored;

  // Received but not finished: is a job still on it?
  const open = absent.filter((r) => eventOf.get(r.leadgenId) === 'received');
  if (open.length === 0) return queued;
  const jobs = await OutboxEventModel.find({
    destination: 'meta_leadgen',
    aggregateId: { $in: open.map((r) => r.leadgenId) },
  })
    .select('aggregateId status lastError')
    .lean();
  const jobOf = new Map(jobs.map((j) => [j.aggregateId, j]));
  const orphans = open.filter((r) => !jobOf.has(r.leadgenId));
  for (const r of orphans) await withTransaction((tx) => enqueueLeadgenJob(r, tx));
  queued += orphans.length;
  // Give up only on what a retry cannot fix (a lead without a phone number).
  const retry = jobs.filter(
    (j) => j.status === 'failed' && !j.lastError?.includes('NO_VALID_PHONE'),
  );
  if (retry.length > 0)
    queued += await requeueFailedJobs({ leadgenIds: retry.map((j) => j.aggregateId) });
  return queued;
}

export async function reconcileConnection(c: ConnectionRow, now = new Date()): Promise<void> {
  const config = getConfig();
  const lookback = now.getTime() - config.META_RECONCILE_LOOKBACK_HOURS * HOUR;
  // Reach back to the last completed run if the worker was off for longer than the usual window.
  const from = Math.min(lookback, (c.lastReconciledAt?.getTime() ?? Infinity) - HOUR);
  const since = new Date(Math.max(from, now.getTime() - MAX_LOOKBACK_MS));

  const run = await MetaSyncRunModel.create({
    connectionId: c._id,
    status: 'running',
    startedAt: now,
  });
  // Only move the schedule while it still holds our own claim: a "check now" or a new token that
  // arrives during this run sets another date, and must lead to another run.
  let claim = c.nextReconcileAt;
  const reschedule = async (at: Date) => {
    const res = await MetaConnectionModel.updateOne(
      { _id: c._id, nextReconcileAt: claim },
      { $set: { nextReconcileAt: at } },
    );
    if (res.matchedCount > 0) claim = at;
  };
  const counts = { formsChecked: 0, leadsChecked: 0, missing: 0 };
  let errorCode: string | null = null;
  try {
    const token = tokenOf(c);
    for await (const forms of listForms(c.pageId, token)) {
      for (const form of forms) {
        await rememberForm(form, c.pageId);
        for await (const leads of listFormLeads(form.id, token, since)) {
          const refs = leads.map((l) => ({
            leadgenId: l.id,
            pageId: c.pageId,
            formId: form.id,
            adId: l.ad_id ?? null,
            occurredAt: Number.isNaN(Date.parse(l.created_time)) ? null : new Date(l.created_time),
          }));
          counts.leadsChecked += refs.length;
          counts.missing += await queueMissing(refs);
        }
        counts.formsChecked += 1;
        // Still busy: keep other workers away from this page for another hour.
        await reschedule(new Date(Date.now() + HOUR));
      }
    }
  } catch (err) {
    errorCode = err instanceof MetaGraphError ? err.kind : 'OTHER';
    logger.error(
      { pageId: c.pageId, errorCode, errorName: err instanceof Error ? err.name : 'unknown' },
      'reconciliation failed, will retry',
    );
    if (errorCode === 'TOKEN_INVALID') await markTokenInvalid(c);
  }
  await MetaSyncRunModel.updateOne(
    { _id: run._id },
    {
      $set: {
        ...counts,
        errorCode,
        status: errorCode ? 'failed' : 'completed',
        finishedAt: new Date(),
      },
    },
  );
  const next = now.getTime() + (errorCode ? 1 : config.META_RECONCILE_INTERVAL_HOURS) * HOUR;
  if (!errorCode)
    await MetaConnectionModel.updateOne({ _id: c._id }, { $set: { lastReconciledAt: now } });
  await reschedule(new Date(next));
  logger.info({ pageId: c.pageId, ...counts, errorCode }, 'reconciliation finished');
}

/** Reconcile every page that is due. The claim is one atomic update, so workers do not overlap. */
export async function runDueReconciliations(now = new Date()): Promise<number> {
  for (let done = 0; ; done++) {
    const c = (await MetaConnectionModel.findOneAndUpdate(
      { status: 'active', nextReconcileAt: { $lte: now } },
      { $set: { nextReconcileAt: new Date(now.getTime() + HOUR) } },
      { returnDocument: 'after' },
    )
      .select('+accessTokenEnc')
      .lean()) as ConnectionRow | null;
    if (!c) return done;
    await reconcileConnection(c, now);
  }
}
