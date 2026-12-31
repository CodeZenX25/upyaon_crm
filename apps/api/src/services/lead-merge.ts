import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type { CreateLeadBody, Lead, LeadExtraAnswer, LeadSource } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel, MAX_TOUCHPOINTS } from '../models/lead-attribution.model';
import type { TouchDoc } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import type { LeadDoc, LeadPhone } from '../models/lead.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { canAccessLead } from './lead-access';
import { toAnswers, toLead } from './lead-mapper';

const MAX_PHONES = 10;
const MAX_EMAILS = 5;
const MAX_TAGS = 10;
const MAX_PROJECTS = 20;

/** What a duplicate submission, or a lead being merged away, can offer to fill gaps. */
export interface FillSource {
  phones: Array<{ e164: string; suspicious: boolean; verified?: boolean }>;
  emails: readonly string[];
  tags: readonly string[];
  projectInterestIds: readonly string[];
  budgetMin?: number | null;
  budgetMax?: number | null;
  locationPreference?: string | null;
  flatSize?: number | null;
  purpose?: LeadDoc['purpose'];
  timeline?: LeadDoc['timeline'];
  paymentMode?: LeadDoc['paymentMode'];
  sourceDetail?: string | null;
}

const union = <T>(a: readonly T[], b: readonly T[], max: number): T[] =>
  [...new Set([...a, ...b])].slice(0, max);

/**
 * Add what the target is missing, never overwrite what it has. Phones from the source join as
 * secondary numbers. Returns a `$set` fragment with only the fields that changed.
 */
export function fillGaps(
  target: Pick<
    LeadDoc,
    | 'phones'
    | 'emails'
    | 'tags'
    | 'projectInterestIds'
    | 'budgetMin'
    | 'budgetMax'
    | 'locationPreference'
    | 'flatSize'
    | 'purpose'
    | 'timeline'
    | 'paymentMode'
    | 'sourceDetail'
  >,
  src: FillSource,
): Record<string, unknown> {
  const set: Record<string, unknown> = {};

  const phones: LeadPhone[] = target.phones.map((p) => ({
    e164: p.e164,
    primary: p.primary,
    suspicious: p.suspicious,
    verified: p.verified,
  }));
  const before = phones.length;
  for (const p of src.phones) {
    if (phones.length >= MAX_PHONES) break;
    if (phones.some((x) => x.e164 === p.e164)) continue;
    phones.push({
      e164: p.e164,
      primary: false,
      suspicious: p.suspicious,
      verified: p.verified ?? false,
    });
  }
  if (phones.length !== before) {
    set.phones = phones;
    set.phoneKeys = phones.map((p) => p.e164);
  }

  const emails = union(target.emails, src.emails, MAX_EMAILS);
  if (emails.length !== target.emails.length) set.emails = emails;
  const tags = union(target.tags, src.tags, MAX_TAGS);
  if (tags.length !== target.tags.length) set.tags = tags;
  const projects = union(
    target.projectInterestIds.map(String),
    src.projectInterestIds,
    MAX_PROJECTS,
  );
  if (projects.length !== target.projectInterestIds.length)
    set.projectInterestIds = projects.map((p) => new Types.ObjectId(p));

  const scalars = [
    'locationPreference',
    'flatSize',
    'purpose',
    'timeline',
    'paymentMode',
    'sourceDetail',
  ] as const;
  for (const key of scalars) {
    const incoming = src[key];
    if (target[key] == null && incoming != null) set[key] = incoming;
  }

  // Budgets are filled as a pair so a mix of two leads can never produce min > max.
  const min = target.budgetMin ?? src.budgetMin ?? null;
  const max = target.budgetMax ?? src.budgetMax ?? null;
  if (
    (min === null || max === null || min <= max) &&
    (min !== target.budgetMin || max !== target.budgetMax)
  ) {
    if (min !== target.budgetMin) set.budgetMin = min;
    if (max !== target.budgetMax) set.budgetMax = max;
  }
  return set;
}

export function buildTouch(
  source: LeadSource,
  attribution: CreateLeadBody['attribution'],
  at: Date,
): TouchDoc {
  return { ...(attribution ?? {}), at, source };
}

/**
 * Add a touch in time order. Events can arrive late or out of order, so first/last touch follow the
 * time of the touch, not the time it was stored. Call it in a transaction that also writes the lead:
 * that write makes concurrent callers take turns.
 */
export async function pushTouch(
  leadId: Types.ObjectId,
  touch: TouchDoc,
  session: ClientSession,
): Promise<void> {
  const doc = await LeadAttributionModel.findOne({ leadId }).session(session).lean();
  const touchpoints = [...(doc?.touchpoints ?? []), touch].sort(
    (a, b) => a.at.getTime() - b.at.getTime(),
  );
  const first = doc?.firstTouch;
  const last = doc?.lastTouch;
  await LeadAttributionModel.updateOne(
    { leadId },
    {
      $set: {
        firstTouch: first && first.at <= touch.at ? first : touch,
        lastTouch: last && last.at > touch.at ? last : touch,
        touchpoints: touchpoints.slice(-MAX_TOUCHPOINTS),
      },
    },
    { upsert: true, session },
  );
}

/** Keep what the lead has; a different value under the same name goes to "name (2)". */
export function addCustom(current: Record<string, string>, extra: Record<string, string>) {
  const out: Record<string, string> = { ...current };
  for (const [name, value] of Object.entries(extra)) {
    let key = name;
    for (let n = 2; key in out && out[key] !== value; n++) key = `${name} (${n})`;
    out[key] = value;
  }
  return out;
}

/** Every answer is kept; the same answer to the same question is kept once. */
export function addAnswers(
  current: readonly LeadExtraAnswer[] | undefined,
  extra: readonly LeadExtraAnswer[] | undefined,
): LeadExtraAnswer[] {
  const out = toAnswers(current);
  for (const a of toAnswers(extra))
    if (!out.some((x) => x.key === a.key && x.rawValue === a.rawValue)) out.push(a);
  return out;
}

/**
 * A create whose phone already belongs to a lead. Inside one transaction the existing lead gets:
 * the new facts it was missing, a new touchpoint (history is kept), a system note, and a
 * duplicate counter. Returns null when the lead vanished or was merged meanwhile, so the caller
 * can start over.
 */
/** Who a create/merge is done for: a signed-in user, or the system (a public form, an import). */
export interface CaptureCaller {
  /** The user to credit in activities, audit and events; null for an unauthenticated capture. */
  actorId: string | null;
  /** Who may see the result. null = nobody: the result never contains a lead. */
  viewer: Actor | null;
}

/** What an external lead system knows about a lead besides the form fields. */
export interface ExternalLead {
  metaLeadId: string;
  /** When the person sent the form, which can be long before it is processed. */
  occurredAt: Date;
  /** The form it was sent with. */
  formId: string | null;
  /** The answers that are not name, phone, e-mail and the like. */
  extraAnswers: LeadExtraAnswer[];
}
export const metaImportKey = (metaLeadId: string): string => `meta:${metaLeadId}`;

export interface MergeOptions {
  external?: ExternalLead;
  /** Free text the person wrote (a form's message). Stored as an escaped-on-render note. */
  note?: string | null;
  /** Audit this merge. Imports pass false and write one audit entry for the whole batch. */
  audit?: boolean;
}

export async function mergeDuplicateSubmission(
  who: CaptureCaller,
  existingId: Types.ObjectId,
  input: CreateLeadBody,
  meta: RequestMeta,
  opts: MergeOptions = {},
): Promise<{ lead: Lead | null; leadId: string } | null> {
  return withTransaction(async (tx) => {
    const target = await LeadModel.findOne({ _id: existingId, mergedInto: null }).session(
      tx.session,
    );
    if (!target) return null;
    const now = new Date();
    const ext = opts.external;
    const at = ext?.occurredAt ?? now;
    const visible = (lead: LeadDoc & { _id: Types.ObjectId }) => ({
      // The caller may not be allowed to see this lead (it belongs to someone else). Then the
      // merge still happened, but nothing about the lead is revealed.
      lead: who.viewer && canAccessLead(who.viewer, lead) ? toLead(lead) : null,
      leadId: String(lead._id),
    });
    // The same external lead was already stored (a second delivery running at the same moment).
    if (
      ext &&
      (target.metaLeadId === ext.metaLeadId ||
        target.importKeys.includes(metaImportKey(ext.metaLeadId)))
    )
      return visible(target);

    const set = fillGaps(target, {
      phones: input.phones,
      emails: input.emails,
      tags: input.tags ?? [],
      projectInterestIds: input.projectInterestIds ?? [],
      budgetMin: input.budgetMin,
      budgetMax: input.budgetMax,
      locationPreference: input.locationPreference,
      flatSize: input.flatSize,
      purpose: input.purpose,
      timeline: input.timeline,
      paymentMode: input.paymentMode,
      sourceDetail: input.sourceDetail,
    });
    // The newest explicit consent statement wins, field by field.
    if (input.consent && !(target.consent.timestamp && target.consent.timestamp > at)) {
      set['consent.marketing'] = input.consent.marketing ?? target.consent.marketing;
      set['consent.whatsapp'] = input.consent.whatsapp ?? target.consent.whatsapp;
      set['consent.timestamp'] = at;
      set['consent.source'] = input.consent.source ?? target.consent.source;
      if (ext || input.consent.source) set['consent.formId'] = ext?.formId ?? null;
    }
    set.lastActivityAt = now;
    if (ext) {
      set.extraAnswers = addAnswers(target.extraAnswers, ext.extraAnswers);
      if (!target.metaLeadId) {
        const taken = await LeadModel.exists({ metaLeadId: ext.metaLeadId })
          .setOptions({ withDeleted: true })
          .session(tx.session);
        if (!taken) set.metaLeadId = ext.metaLeadId;
      }
    }

    const updated = await LeadModel.findOneAndUpdate(
      { _id: target._id },
      {
        $set: set,
        $inc: { duplicateCount: 1 },
        ...(ext ? { $addToSet: { importKeys: metaImportKey(ext.metaLeadId) } } : {}),
      },
      { returnDocument: 'after', session: tx.session },
    );
    if (!updated) return null;

    await pushTouch(target._id, buildTouch(input.source, input.attribution, at), tx.session);
    await LeadActivityModel.create(
      [
        {
          leadId: target._id,
          type: 'note',
          summary: `Duplicate submission received (source: ${input.source}). Details were merged into this lead.`,
          occurredAt: now,
          actorId: who.actorId ? new Types.ObjectId(who.actorId) : null,
          system: true,
        },
        ...(opts.note
          ? [
              {
                leadId: target._id,
                type: 'note' as const,
                summary: opts.note.slice(0, 2000),
                occurredAt: now,
                actorId: null,
                system: false,
              },
            ]
          : []),
      ],
      { session: tx.session, ordered: true },
    );
    if (opts.audit !== false)
      await recordAudit(
        {
          action: 'lead.duplicate_merged',
          actorId: who.actorId,
          targetType: 'lead',
          targetId: String(target._id),
          metadata: { source: input.source },
        },
        meta,
        tx.session,
      );
    return visible(updated);
  });
}

const earliest = (a: Date | null | undefined, b: Date | null | undefined): Date | null =>
  a && b ? (a < b ? a : b) : (a ?? b ?? null);
const latest = (a: Date | null | undefined, b: Date | null | undefined): Date | null =>
  a && b ? (a > b ? a : b) : (a ?? b ?? null);

/**
 * Merge `sourceId` into `targetId`. Needs lead:assign (managers and admins). Nothing is lost:
 *  - every activity of the source moves to the target (and remembers where it came from)
 *  - the source's touchpoints join the target's, first/last touch recomputed
 *  - phones, emails, tags and interests are added to the target; target values win on conflict
 *  - the newest consent statement wins
 *  - the source stays as a record with `mergedInto` set and its phone freed, and its stage history intact
 */
export async function mergeLeads(
  actor: Actor,
  targetId: string,
  sourceId: string,
  meta: RequestMeta,
): Promise<Lead> {
  requirePermission(actor, 'lead:assign');
  if (targetId === sourceId)
    throw new ValidationError('A lead cannot be merged into itself', {
      details: [{ path: 'sourceId', code: 'same_lead' }],
    });
  if (!Types.ObjectId.isValid(targetId) || !Types.ObjectId.isValid(sourceId))
    throw new NotFoundError('Lead not found');

  return withTransaction(async (tx) => {
    // One after the other: a transaction's session cannot run two operations at the same time.
    const target = await LeadModel.findById(targetId).session(tx.session);
    const source = await LeadModel.findById(sourceId).session(tx.session);
    if (!target || !source || !canAccessLead(actor, target) || !canAccessLead(actor, source))
      throw new NotFoundError('Lead not found');
    if (target.mergedInto || source.mergedInto)
      throw new ConflictError('One of the leads was already merged', {
        code: ERROR_CODES.LEAD_MERGED,
      });
    const now = new Date();

    // Claim the source first. A concurrent merge of the same source finds nothing here.
    const claimed = await LeadModel.findOneAndUpdate(
      { _id: source._id, mergedInto: null },
      { $set: { mergedInto: target._id, mergedAt: now, primaryPhone: null } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!claimed)
      throw new ConflictError('The source lead was already merged', {
        code: ERROR_CODES.LEAD_MERGED,
      });

    const set = fillGaps(target, {
      phones: source.phones,
      emails: source.emails,
      tags: source.tags,
      projectInterestIds: source.projectInterestIds.map(String),
      budgetMin: source.budgetMin,
      budgetMax: source.budgetMax,
      locationPreference: source.locationPreference,
      flatSize: source.flatSize,
      purpose: source.purpose,
      timeline: source.timeline,
      paymentMode: source.paymentMode,
      sourceDetail: source.sourceDetail,
    });
    const first = earliest(target.firstContactedAt, source.firstContactedAt);
    if (first?.getTime() !== target.firstContactedAt?.getTime()) set.firstContactedAt = first;
    set.lastActivityAt = latest(target.lastActivityAt, source.lastActivityAt);
    // The survivor also remembers the imported rows, so the same file is not imported again.
    const importKeys = union(
      target.importKeys,
      [...source.importKeys, ...(source.metaLeadId ? [`meta:${source.metaLeadId}`] : [])],
      1000,
    );
    if (importKeys.length !== target.importKeys.length) set.importKeys = importKeys;
    set.customFields = { ...source.customFields, ...target.customFields };
    set.extraAnswers = addAnswers(target.extraAnswers, source.extraAnswers);
    if (!target.ownerId && source.ownerId) {
      set.ownerId = source.ownerId;
      set.teamId = source.teamId;
      set.assignedAt = source.assignedAt ?? now;
    }
    const sourceConsentNewer =
      source.consent.timestamp &&
      (!target.consent.timestamp || source.consent.timestamp > target.consent.timestamp);
    if (sourceConsentNewer) set.consent = { ...source.consent };

    const updated = await LeadModel.findOneAndUpdate(
      { _id: target._id },
      { $set: set, $inc: { duplicateCount: source.duplicateCount + 1 } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!updated) throw new NotFoundError('Lead not found');

    await LeadActivityModel.updateMany(
      { leadId: source._id },
      { $set: { leadId: target._id, mergedFromLeadId: source._id } },
      { session: tx.session },
    );
    await LeadActivityModel.create(
      [
        {
          leadId: target._id,
          type: 'note',
          summary: `Lead ${String(source._id)} was merged into this lead.`,
          occurredAt: now,
          actorId: new Types.ObjectId(actor.id),
          system: true,
        },
      ],
      { session: tx.session, ordered: true },
    );

    const a = await LeadAttributionModel.findOne({ leadId: target._id }).session(tx.session);
    const b = await LeadAttributionModel.findOne({ leadId: source._id }).session(tx.session);
    if (b) {
      const all = [...(a?.touchpoints ?? []), ...b.touchpoints].sort(
        (x, y) => x.at.getTime() - y.at.getTime(),
      );
      const firstTouch = all[0] ?? null;
      const lastTouch = all[all.length - 1] ?? null;
      await LeadAttributionModel.updateOne(
        { leadId: target._id },
        {
          $set: {
            firstTouch:
              a?.firstTouch && firstTouch && a.firstTouch.at <= firstTouch.at
                ? a.firstTouch
                : firstTouch,
            lastTouch,
            touchpoints: all.slice(-MAX_TOUCHPOINTS),
          },
        },
        { upsert: true, session: tx.session },
      );
    }

    await recordAudit(
      {
        action: 'lead.merged',
        actorId: actor.id,
        targetType: 'lead',
        targetId: String(target._id),
        metadata: { sourceId: String(source._id) },
      },
      meta,
      tx.session,
    );
    return toLead(updated);
  });
}
