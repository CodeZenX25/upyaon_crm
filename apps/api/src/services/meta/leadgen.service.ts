/** From a leadgen notification to a lead: store the event, queue the job, do the job. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Types } from 'mongoose';
import { z } from 'zod';
import { ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../../config';
import { createDomainEvent } from '../../events/domain-event';
import { enqueueOutbox } from '../../events/outbox';
import { withTransaction } from '../../lib/db';
import { BadRequestError, ServiceUnavailableError, UnauthorizedError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { LeadModel } from '../../models/lead.model';
import { MetaFormModel } from '../../models/meta-form.model';
import type { MetaFormDoc } from '../../models/meta-form.model';
import { WebhookEventModel } from '../../models/webhook-event.model';
import type { WebhookEventDoc } from '../../models/webhook-event.model';
import { decideOwner } from '../assignment-engine';
import { metaImportKey } from '../lead-merge';
import { createLeadCore } from '../lead.service';
import { findConnection, markTokenInvalid, tokenOf } from './connection.service';
import { MetaLeadJobError } from './errors';
import { rememberForm } from './form.service';
import { MetaGraphError, fetchForm, fetchLead } from './graph';
import type { GraphLead } from './graph';
import { parseJsonExact } from './json';
import { mapMetaLead } from './map-lead';

/** The `ip` of audit entries written by this import: tells its leads from file imports. */
export const META_LEADGEN_ORIGIN = 'meta-leadgen';

const isDuplicateKey = (e: unknown): boolean => (e as { code?: unknown })?.code === 11000;

function safeEqual(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => createHmac('sha256', 'compare').update(s).digest());
  return timingSafeEqual(x as Buffer, y as Buffer);
}

const notConfigured = () =>
  new ServiceUnavailableError('The Meta webhook is not configured', {
    code: ERROR_CODES.META_NOT_CONFIGURED,
  });

/** GET: Meta checks that we own the URL. Returns the challenge to echo, or null to refuse. */
export function verifyWebhookChallenge(params: URLSearchParams): string | null {
  const expected = getConfig().META_WEBHOOK_VERIFY_TOKEN;
  if (!expected) throw notConfigured();
  const challenge = params.get('hub.challenge') ?? '';
  return params.get('hub.mode') === 'subscribe' &&
    safeEqual(params.get('hub.verify_token') ?? '', expected) &&
    /^[\w-]{1,200}$/.test(challenge)
    ? challenge
    : null;
}

/** HMAC-SHA256 of the exact bytes received, with the app secret. */
export function assertSignature(raw: Buffer, header: string | null): void {
  const secret = getConfig().META_APP_SECRET;
  if (!secret) throw notConfigured();
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  if (!header || !safeEqual(header, expected))
    throw new UnauthorizedError('Invalid signature', { code: ERROR_CODES.SIGNATURE_INVALID });
}

const Id = z
  .union([z.string(), z.number().int().nonnegative()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,40}$/));
const OptionalId = Id.nullish().catch(null);
const LeadgenValueSchema = z.object({
  leadgen_id: Id,
  page_id: Id,
  form_id: OptionalId,
  ad_id: OptionalId,
  created_time: z.coerce.number().positive().max(4e9).nullish().catch(null),
});
const NotificationSchema = z.object({
  object: z.string(),
  entry: z
    .array(
      z.object({
        changes: z.array(z.object({ field: z.string(), value: z.unknown() })).default([]),
      }),
    )
    .default([]),
});

export interface LeadgenRef {
  leadgenId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
  occurredAt: Date | null;
}

/** The leads named in a notification. Other kinds of change are ignored. */
export function parseNotification(raw: Buffer): LeadgenRef[] {
  let json: unknown;
  try {
    json = parseJsonExact(raw.toString('utf8'));
  } catch {
    throw new BadRequestError('Malformed JSON', { code: ERROR_CODES.INVALID_JSON });
  }
  const body = NotificationSchema.safeParse(json);
  if (!body.success || body.data.object !== 'page') return [];
  const changes = body.data.entry.flatMap((e) => e.changes).filter((c) => c.field === 'leadgen');
  const refs = changes.flatMap((c) => {
    const v = LeadgenValueSchema.safeParse(c.value);
    if (!v.success) return [];
    return [
      {
        leadgenId: v.data.leadgen_id,
        pageId: v.data.page_id,
        formId: v.data.form_id ?? null,
        adId: v.data.ad_id ?? null,
        occurredAt: v.data.created_time ? new Date(v.data.created_time * 1000) : null,
      },
    ];
  });
  if (refs.length < changes.length)
    logger.warn({ skipped: changes.length - refs.length }, 'leadgen changes without usable ids');
  return refs;
}

const CHUNK = 100;

/**
 * Store each lead reference once and queue its job, both in one transaction, so an event can never
 * be stored without a job. A lead seen before only counts the extra delivery.
 */
export async function receiveLeadgen(
  refs: LeadgenRef[],
  origin: WebhookEventDoc['origin'],
): Promise<{ stored: number }> {
  const byId = new Map(refs.map((r) => [r.leadgenId, r]));
  let stored = 0;
  for (let attempt = 0; byId.size > 0; attempt++) {
    const known = await WebhookEventModel.find({ leadgenId: { $in: [...byId.keys()] } })
      .select('leadgenId')
      .lean();
    if (known.length > 0)
      await WebhookEventModel.updateMany(
        { leadgenId: { $in: known.map((k) => k.leadgenId) } },
        { $inc: { deliveries: 1 } },
      );
    for (const k of known) byId.delete(k.leadgenId);

    try {
      while (byId.size > 0) {
        const chunk = [...byId.values()].slice(0, CHUNK);
        await withTransaction(async (tx) => {
          const receivedAt = new Date();
          await WebhookEventModel.insertMany(
            chunk.map((r) => ({ ...r, origin, receivedAt })),
            { session: tx.session, ordered: true },
          );
          for (const r of chunk) await enqueueLeadgenJob(r, tx);
        });
        stored += chunk.length;
        for (const r of chunk) byId.delete(r.leadgenId);
      }
    } catch (err) {
      // The same event is being stored by another delivery right now: look again.
      if (!isDuplicateKey(err) || attempt >= 4) throw err;
    }
  }
  return { stored };
}

export const enqueueLeadgenJob = (
  r: Pick<LeadgenRef, 'leadgenId' | 'pageId'>,
  tx: Parameters<typeof enqueueOutbox>[0],
) =>
  enqueueOutbox(
    tx,
    createDomainEvent({
      type: 'meta.leadgenReceived',
      aggregateType: 'meta_lead',
      aggregateId: r.leadgenId,
      payload: { leadgenId: r.leadgenId, pageId: r.pageId },
    }),
    { destinations: ['meta_leadgen'], dedupeKey: `leadgen:${r.leadgenId}` },
  );

/** Leads (deleted and merged ones too) that already came from these Meta leads: meta id -> lead. */
export async function findImported(leadgenIds: string[]): Promise<Map<string, Types.ObjectId>> {
  const keys = new Map(leadgenIds.map((id) => [metaImportKey(id), id]));
  const leads = await LeadModel.find({
    $or: [{ metaLeadId: { $in: leadgenIds } }, { importKeys: { $in: [...keys.keys()] } }],
  })
    .withDeleted()
    .select('_id metaLeadId importKeys')
    .lean();
  const out = new Map<string, Types.ObjectId>();
  for (const l of leads) {
    if (l.metaLeadId) out.set(l.metaLeadId, l._id as Types.ObjectId);
    for (const k of l.importKeys) {
      const id = keys.get(k);
      if (id) out.set(id, l._id as Types.ObjectId);
    }
  }
  return out;
}

const finish = (
  leadgenId: string,
  status: 'processed' | 'ignored',
  leadId: Types.ObjectId | null,
) =>
  WebhookEventModel.updateOne({ leadgenId }, { $set: { status, leadId, processedAt: new Date() } });

/** The form's rules. Knowing the form is useful, but failing to load it must not stop the lead. */
async function rulesFor(
  lead: GraphLead,
  formId: string | null,
  pageId: string,
  token: string,
): Promise<MetaFormDoc | null> {
  if (!formId) return null;
  const known = await MetaFormModel.findOne({ formId }).lean();
  let form = { id: formId, questions: lead.field_data.map((f) => ({ key: f.name })) };
  if (!known?.name)
    form = await fetchForm(formId, token).then(
      (f) => ({ ...f, id: formId, questions: [...(f.questions ?? []), ...form.questions] }),
      () => form,
    );
  return rememberForm(form, pageId);
}

/**
 * The job. Safe to run twice, at the same time or after a crash: the lead is keyed by its Meta id.
 * Throws when it should be tried again (or MetaLeadJobError.permanent when that cannot help).
 */
export async function processLeadgenJob(leadgenId: string): Promise<void> {
  const event = await WebhookEventModel.findOne({ leadgenId }).lean();
  if (!event || event.status !== 'received') return;

  // It may have come in through a file import already.
  const imported = (await findImported([leadgenId])).get(leadgenId);
  if (imported) {
    await finish(leadgenId, 'processed', imported);
    return;
  }

  const connection = await findConnection(event.pageId);
  if (!connection) throw new MetaLeadJobError('NO_CONNECTION');
  const token = tokenOf(connection);
  let lead: GraphLead;
  try {
    lead = await fetchLead(leadgenId, token);
  } catch (err) {
    if (err instanceof MetaGraphError && err.kind === 'TOKEN_INVALID')
      await markTokenInvalid(connection);
    throw err;
  }
  if (lead.id !== leadgenId) throw new MetaGraphError('INVALID_RESPONSE');

  const formId = lead.form_id ?? event.formId;
  const rules = await rulesFor(lead, formId, event.pageId, token);
  const mapped = mapMetaLead(
    { ...lead, form_id: formId, ad_id: lead.ad_id ?? event.adId },
    rules,
    new Date(),
  );
  if (mapped.kind === 'test') {
    await finish(leadgenId, 'ignored', null);
    return;
  }
  // Without a phone number there is no lead to create. Kept in the failed list, never dropped.
  if (mapped.kind === 'no_phone') throw new MetaLeadJobError('NO_VALID_PHONE', true);

  const { leadId } = await createLeadCore(
    { actorId: null, viewer: null },
    mapped.body,
    { ip: META_LEADGEN_ORIGIN },
    {
      note: mapped.note,
      external: mapped.external,
      resolveOwner: () =>
        decideOwner({ source: 'meta_lead_ad', projectInterestIds: [] }, mapped.body.attribution),
    },
  );
  await finish(leadgenId, 'processed', new Types.ObjectId(leadId));
}
