/** Connecting a Facebook page, watching its token, and the integration's health. */
import { Types } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type { ConnectMetaPageBody, MetaConnection, MetaHealth, MetaSyncRun } from '@re-crm/shared';
import { getConfig } from '../../config';
import { getEmailProvider } from '../../email/provider';
import { tokenAlertEmail } from '../../email/templates';
import { createDomainEvent } from '../../events/domain-event';
import { enqueueOutbox } from '../../events/outbox';
import { requirePermission } from '../../lib/auth/rbac';
import type { Actor } from '../../lib/auth/rbac';
import { withTransaction } from '../../lib/db';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { decryptSecret, encryptSecret } from '../../lib/secret-box';
import { MetaConnectionModel } from '../../models/meta-connection.model';
import type { MetaConnectionDoc, TokenAlertLevel } from '../../models/meta-connection.model';
import { MetaSyncRunModel } from '../../models/meta-sync-run.model';
import type { MetaSyncRunDoc } from '../../models/meta-sync-run.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { UserModel } from '../../models/user.model';
import { WebhookEventModel } from '../../models/webhook-event.model';
import { recordAudit } from '../audit.service';
import type { RequestMeta } from '../audit.service';
import {
  MetaGraphError,
  fetchPage,
  inspectToken,
  missingMetaConfig,
  requireMetaConfig,
  subscribePage,
} from './graph';
import type { TokenInfo } from './graph';
import { requeueFailedJobs } from './jobs.service';

export type ConnectionRow = MetaConnectionDoc & { _id: Types.ObjectId };
const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const systemMeta: RequestMeta = { ip: 'system' };

export const tokenOf = (c: Pick<ConnectionRow, 'accessTokenEnc' | 'pageId'>): string =>
  decryptSecret(c.accessTokenEnc, `meta:${c.pageId}`);

export const findConnection = (pageId: string): Promise<ConnectionRow | null> =>
  MetaConnectionModel.findOne({ pageId })
    .select('+accessTokenEnc')
    .lean() as Promise<ConnectionRow | null>;

const expiringSoon = (expiresAt: Date | null, now = Date.now()) =>
  expiresAt !== null && expiresAt.getTime() - now <= getConfig().META_TOKEN_WARNING_DAYS * DAY;

const toRun = (r: MetaSyncRunDoc): MetaSyncRun => ({
  status: r.status,
  startedAt: r.startedAt.toISOString(),
  finishedAt: iso(r.finishedAt),
  formsChecked: r.formsChecked,
  leadsChecked: r.leadsChecked,
  missing: r.missing,
  errorCode: r.errorCode,
});

/** Explicit field list: the encrypted token can never slip into a response. */
const toConnection = (c: ConnectionRow, run: MetaSyncRunDoc | null): MetaConnection => ({
  id: String(c._id),
  pageId: c.pageId,
  pageName: c.pageName,
  appId: c.appId,
  status: c.status,
  tokenExpiresAt: iso(c.tokenExpiresAt),
  tokenExpiringSoon: expiringSoon(c.tokenExpiresAt),
  tokenCheckedAt: iso(c.tokenCheckedAt),
  scopes: [...c.scopes],
  webhookSubscribed: c.webhookSubscribed,
  lastReconciledAt: iso(c.lastReconciledAt),
  lastRun: run ? toRun(run) : null,
});

const lastRunOf = (id: Types.ObjectId) =>
  MetaSyncRunModel.findOne({ connectionId: id }).sort({ startedAt: -1 }).lean();

// ---- connect / disconnect ----------------------------------------------------------------------
/** What the person who typed the token sees when Meta refuses it. */
function connectError(err: unknown): unknown {
  if (!(err instanceof MetaGraphError)) return err;
  if (err.kind === 'TOKEN_INVALID' || err.kind === 'GRAPH_REJECTED')
    return new ValidationError('Meta did not accept these details', {
      code: ERROR_CODES.META_TOKEN_REJECTED,
    });
  return new ServiceUnavailableError('Meta cannot be reached right now', {
    code: ERROR_CODES.META_UNAVAILABLE,
  });
}

/** Check the token with Meta, then store it encrypted. Also used to replace a page's token. */
export async function connectPage(
  actor: Actor,
  body: ConnectMetaPageBody,
  meta: RequestMeta,
): Promise<MetaConnection> {
  requirePermission(actor, 'settings:manage');
  requireMetaConfig();

  let token = body.accessToken;
  let pageName: string | null;
  let info: TokenInfo;
  let webhookSubscribed = true;
  try {
    info = await inspectToken(body.appId, token);
    if (!info.valid || (info.appId !== null && info.appId !== body.appId))
      throw new MetaGraphError('TOKEN_INVALID');
    const page = await fetchPage(body.pageId, token);
    pageName = page.name?.slice(0, 200) ?? null;
    // A user or system-user token was given: store the page's own token instead.
    if (page.access_token && page.access_token !== token) {
      token = page.access_token;
      info = await inspectToken(body.appId, token);
      if (!info.valid) throw new MetaGraphError('TOKEN_INVALID');
    }
    await subscribePage(body.pageId, token).catch((err: unknown) => {
      if (!(err instanceof MetaGraphError)) throw err;
      logger.warn({ kind: err.kind }, 'could not subscribe the page to the webhook');
      webhookSubscribed = false; // shown on the health page; the daily check still finds leads
    });
  } catch (err) {
    throw connectError(err);
  }

  const now = new Date();
  const saved = await withTransaction(async (tx) => {
    const row = await MetaConnectionModel.findOneAndUpdate(
      { pageId: body.pageId, deletedAt: null },
      {
        $set: {
          appId: body.appId,
          pageName,
          accessTokenEnc: encryptSecret(token, `meta:${body.pageId}`),
          tokenSetAt: now,
          status: 'active',
          tokenExpiresAt: info.expiresAt,
          tokenCheckedAt: now,
          scopes: info.scopes.slice(0, 50),
          alertLevel: null,
          webhookSubscribed,
          nextReconcileAt: now, // catch up at once on whatever was missed
          nextTokenCheckAt: now,
          connectedBy: new Types.ObjectId(actor.id),
        },
      },
      { upsert: true, returnDocument: 'after', session: tx.session },
    ).lean();
    await recordAudit(
      {
        action: 'meta.connected',
        actorId: actor.id,
        targetType: 'meta_page',
        targetId: body.pageId,
        metadata: { webhookSubscribed },
      },
      meta,
      tx.session,
    );
    return row as ConnectionRow;
  });
  await requeueFailedJobs({ pageId: body.pageId });
  return toConnection(saved, await lastRunOf(saved._id));
}

export async function disconnectPage(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'settings:manage');
  await withTransaction(async (tx) => {
    const row = Types.ObjectId.isValid(id)
      ? await MetaConnectionModel.findOneAndUpdate(
          { _id: id, deletedAt: null },
          {
            $set: {
              deletedAt: new Date(),
              deletedBy: new Types.ObjectId(actor.id),
              accessTokenEnc: '',
            },
          },
          { session: tx.session },
        ).lean()
      : null;
    if (!row) throw new NotFoundError('Connection not found');
    await recordAudit(
      {
        action: 'meta.disconnected',
        actorId: actor.id,
        targetType: 'meta_page',
        targetId: row.pageId,
      },
      meta,
      tx.session,
    );
  });
}

/** The worker does the work; this only makes the page due now. */
export async function requestReconcile(actor: Actor, id: string, meta: RequestMeta) {
  requirePermission(actor, 'settings:manage');
  const row = Types.ObjectId.isValid(id)
    ? await MetaConnectionModel.findOneAndUpdate(
        { _id: id },
        { $set: { nextReconcileAt: new Date() } },
      ).lean()
    : null;
  if (!row) throw new NotFoundError('Connection not found');
  await recordAudit(
    {
      action: 'meta.reconcile_requested',
      actorId: actor.id,
      targetType: 'meta_page',
      targetId: row.pageId,
    },
    meta,
  );
  return { queued: true };
}

// ---- token monitoring --------------------------------------------------------------------------
function levelOf(status: MetaConnectionDoc['status'], expiresAt: Date | null, now: Date) {
  if (status === 'invalid') return 'invalid';
  if (!expiringSoon(expiresAt, now.getTime()) || !expiresAt) return null;
  return expiresAt.getTime() - now.getTime() <= 3 * DAY ? 'urgent' : 'soon';
}

/** Save what is known about the token and tell every ADMIN once per level. */
async function saveTokenState(
  c: ConnectionRow,
  state: Pick<MetaConnectionDoc, 'status'> & Partial<MetaConnectionDoc>,
  now: Date,
): Promise<void> {
  const level: TokenAlertLevel | null = levelOf(
    state.status,
    state.tokenExpiresAt === undefined ? c.tokenExpiresAt : state.tokenExpiresAt,
    now,
  );
  await withTransaction(async (tx) => {
    // `tokenSetAt` guards against an answer about a token that was replaced meanwhile.
    const before = await MetaConnectionModel.findOneAndUpdate(
      { _id: c._id, tokenSetAt: c.tokenSetAt },
      { $set: { ...state, alertLevel: level } },
      { session: tx.session, returnDocument: 'before' },
    ).lean();
    if (!before || level === null || before.alertLevel === level) return;
    const admins = await UserModel.find({ roles: 'ADMIN', status: 'active' })
      .select('_id')
      .session(tx.session)
      .lean();
    for (const admin of admins)
      await enqueueOutbox(
        tx,
        createDomainEvent({
          type: 'integration.tokenAlert',
          aggregateType: 'meta_connection',
          aggregateId: String(c._id),
          payload: { connectionId: String(c._id), adminId: String(admin._id), level },
        }),
        {
          destinations: ['email'],
          // The same outage reported twice is one alert; a later one is a new alert.
          dedupeKey: `token-alert:${String(c._id)}:${String(admin._id)}:${level}:${now.toISOString()}`,
        },
      );
    await recordAudit(
      {
        action: 'meta.token_alert',
        targetType: 'meta_page',
        targetId: c.pageId,
        metadata: { level },
      },
      systemMeta,
      tx.session,
    );
  });
}

/** Meta refused the token while we were using it. */
export const markTokenInvalid = (c: ConnectionRow, now = new Date()): Promise<void> =>
  saveTokenState(c, { status: 'invalid' }, now);

/** Ask Meta about the token of each page that is due. Safe with several workers. */
export async function runDueTokenChecks(now = new Date()): Promise<number> {
  let checked = 0;
  for (;;) {
    const c = (await MetaConnectionModel.findOneAndUpdate(
      { nextTokenCheckAt: { $lte: now } },
      { $set: { nextTokenCheckAt: new Date(now.getTime() + HOUR) } }, // retried in 1h if it fails
      { returnDocument: 'after' },
    )
      .select('+accessTokenEnc')
      .lean()) as ConnectionRow | null;
    if (!c) return checked;
    checked += 1;
    try {
      const info = await inspectToken(c.appId, tokenOf(c));
      await saveTokenState(
        c,
        {
          status: info.valid ? 'active' : 'invalid',
          tokenExpiresAt: info.expiresAt,
          tokenCheckedAt: now,
          scopes: info.scopes.slice(0, 50),
          nextTokenCheckAt: new Date(now.getTime() + DAY),
        },
        now,
      );
      if (info.valid && c.status === 'invalid') await requeueFailedJobs({ pageId: c.pageId });
    } catch (err) {
      logger.warn(
        {
          pageId: c.pageId,
          reason: err instanceof MetaGraphError ? err.kind : (err as Error).name,
        },
        'token check failed, will retry',
      );
    }
  }
}

/** Outbox handler (destination "email"). Throws so the outbox retries. */
export async function deliverTokenAlert(payload: Record<string, unknown>): Promise<void> {
  const [admin, connection] = await Promise.all([
    UserModel.findOne({ _id: String(payload.adminId), status: 'active' }).lean(),
    MetaConnectionModel.findOne({ _id: String(payload.connectionId) }).lean(),
  ]);
  if (!admin || !connection) return; // left the company, or the page was disconnected
  await getEmailProvider().send(
    tokenAlertEmail(
      admin.email,
      connection.pageName ?? connection.pageId,
      payload.level === 'invalid',
    ),
  );
}

// ---- health ------------------------------------------------------------------------------------
export async function getMetaHealth(actor: Actor): Promise<MetaHealth> {
  requirePermission(actor, 'campaign:read');
  const jobs = { destination: 'meta_leadgen' as const };
  const [connections, last, pendingJobs, failedJobs] = await Promise.all([
    MetaConnectionModel.find({}).sort({ createdAt: 1 }).lean() as Promise<ConnectionRow[]>,
    WebhookEventModel.findOne({}).sort({ receivedAt: -1 }).lean(),
    OutboxEventModel.countDocuments({ ...jobs, status: { $in: ['pending', 'processing'] } }),
    OutboxEventModel.countDocuments({ ...jobs, status: 'failed' }),
  ]);
  return {
    missingConfig: missingMetaConfig(),
    webhookUrl: `${getConfig().PUBLIC_API_URL.replace(/\/$/, '')}/api/webhooks/meta`,
    connections: await Promise.all(
      connections.map(async (c) => toConnection(c, await lastRunOf(c._id))),
    ),
    lastEvent: last
      ? {
          receivedAt: last.receivedAt.toISOString(),
          status: last.status,
          origin: last.origin,
          formId: last.formId,
        }
      : null,
    pendingJobs,
    failedJobs,
  };
}
