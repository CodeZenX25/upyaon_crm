/** Writing the rows of an import: new leads in bulk, and facts added to existing leads. */
import { Types } from 'mongoose';
import type { LeadImportBody, ParsedLeadRow } from '@re-crm/shared';
import { createDomainEvent } from '../events/domain-event';
import { publishDomainEvent } from '../events/outbox';
import { withTransaction } from '../lib/db';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel, MAX_TOUCHPOINTS } from '../models/lead-attribution.model';
import type { TouchDoc } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import type { Assignee } from './assignment.service';
import type { RequestMeta } from './audit.service';
import { leadDestinations } from './lead-events';
import { hasAdData } from './lead-import.plan';
import { fillGaps } from './lead-merge';

export interface ImportContext {
  body: LeadImportBody;
  actorId: string;
  batchId: Types.ObjectId;
  meta: RequestMeta;
}
export type ImportOwner = Pick<Assignee, 'ownerId' | 'teamId'> | null;
export interface NewRow {
  row: ParsedLeadRow;
  key: string;
  owner: ImportOwner;
}

const oid = (id: string) => new Types.ObjectId(id);

const touchOf = (ctx: ImportContext, r: ParsedLeadRow, now: Date): TouchDoc => ({
  ...r.touch,
  at: r.createdAt ? new Date(r.createdAt) : now,
  source: ctx.body.source,
});

const sourceDetailOf = (ctx: ImportContext, r: ParsedLeadRow): string =>
  r.sourceDetail ??
  (ctx.body.source === 'meta_lead_import'
    ? (r.touch.campaignName ?? r.touch.formName)
    : undefined) ??
  `Import: ${ctx.body.fileName}`.slice(0, 200);

/** The consent source is kept even without consent: it says where the person came from. */
function consentOf(ctx: ImportContext, now: Date) {
  const marketing = ctx.body.consent?.marketing ?? false;
  const whatsapp = ctx.body.consent?.whatsapp ?? false;
  return {
    marketing,
    whatsapp,
    timestamp: marketing || whatsapp ? now : null,
    source: ctx.body.consent?.source ?? null,
  };
}

const noteDocs = (ctx: ImportContext, leadId: Types.ObjectId, notes: readonly string[], at: Date) =>
  notes.map((summary) => ({
    leadId,
    type: 'note' as const,
    summary,
    occurredAt: at,
    actorId: oid(ctx.actorId),
    system: false,
  }));

/** Create leads with their attribution, history and notes in one transaction (all or none). */
export async function createLeads(
  ctx: ImportContext,
  rows: NewRow[],
): Promise<Map<number, Types.ObjectId>> {
  return withTransaction(async (tx) => {
    const now = new Date();
    const built = rows.map(({ row: r, key, owner }) => {
      const created = r.createdAt ? new Date(r.createdAt) : now;
      const primary = r.phones.find((p) => p.primary) ?? (r.phones[0] as (typeof r.phones)[0]);
      const stage = r.stage ?? 'new';
      const doc = {
        _id: new Types.ObjectId(),
        name: r.name,
        nameKey: r.name.trim().toLowerCase(),
        phones: r.phones.map((p) => ({
          e164: p.e164,
          primary: p.e164 === primary.e164,
          suspicious: p.suspicious,
          verified: false,
        })),
        primaryPhone: primary.e164,
        phoneKeys: r.phones.map((p) => p.e164),
        emails: r.emails,
        source: ctx.body.source,
        sourceDetail: sourceDetailOf(ctx, r),
        stage,
        lostReason: stage === 'lost' ? ('other' as const) : null,
        stageEnteredAt: now,
        ownerId: owner?.ownerId ?? null,
        teamId: owner?.teamId ?? null,
        assignedAt: owner ? now : null,
        projectInterestIds: ctx.body.projectId ? [oid(ctx.body.projectId)] : [],
        budgetMin: r.budgetMin,
        budgetMax: r.budgetMax,
        locationPreference: r.locationPreference,
        flatSize: r.flatSize,
        purpose: r.purpose,
        timeline: r.timeline,
        paymentMode: r.paymentMode,
        tags: r.tags,
        consent: consentOf(ctx, now),
        createdBy: oid(ctx.actorId),
        importBatchId: ctx.batchId,
        ...(r.metaLeadId ? { metaLeadId: r.metaLeadId } : {}),
        importKeys: [key],
        customFields: r.customFields,
        // The date the person became a lead (from the file), not the date of the upload.
        createdAt: created,
        updatedAt: now,
      };
      return { doc, row: r };
    });
    const docs = built.map((b) => b.doc);
    await LeadModel.insertMany(docs, { session: tx.session, ordered: true, timestamps: false });
    await LeadAttributionModel.insertMany(
      built.map(({ doc, row }) => {
        const touch = touchOf(ctx, row, now);
        return { leadId: doc._id, firstTouch: touch, lastTouch: touch, touchpoints: [touch] };
      }),
      { session: tx.session, ordered: true },
    );
    await StageHistoryModel.insertMany(
      docs.map((d) => ({
        leadId: d._id,
        from: null,
        to: d.stage,
        actorId: oid(ctx.actorId),
        at: now,
        durationMs: null,
        lostReason: d.lostReason,
        note: null,
      })),
      { session: tx.session, ordered: true },
    );
    const notes = built.flatMap(({ doc, row }) => noteDocs(ctx, doc._id, row.notes, doc.createdAt));
    if (notes.length > 0)
      await LeadActivityModel.insertMany(notes, { session: tx.session, ordered: true });
    // Domain events: cheap unless a destination needs an outbox row.
    for (const d of docs) {
      await publishDomainEvent(
        tx,
        createDomainEvent({
          type: 'lead.created',
          aggregateType: 'lead',
          aggregateId: String(d._id),
          payload: { leadId: String(d._id), source: ctx.body.source },
          actorId: ctx.actorId,
          correlationId: ctx.meta.requestId,
        }),
        {
          destinations: leadDestinations({
            consentMarketing: d.consent.marketing,
            isMetaLead: ctx.body.source === 'meta_lead_ad',
          }),
        },
      );
    }
    return new Map(built.map((b) => [b.row.row, b.doc._id]));
  });
}

/** Keep what the lead has; a different value under the same name goes to "name (2)". */
function addCustom(current: Record<string, string>, extra: Record<string, string>) {
  const out: Record<string, string> = { ...current };
  for (const [name, value] of Object.entries(extra)) {
    let key = name;
    for (let n = 2; key in out && out[key] !== value; n++) key = `${name} (${n})`;
    out[key] = value;
  }
  return out;
}

const isBare = (t: TouchDoc) => !hasAdData(t) && !t.utmSource && !t.utmCampaign && !t.fbclid;

/**
 * Add a duplicate row to an existing lead without overwriting anything. Returns 'skipped' when this
 * row is already on the lead (a second import running at the same moment).
 */
export async function addToLead(
  ctx: ImportContext,
  leadId: Types.ObjectId,
  r: ParsedLeadRow,
  key: string,
  kind: 'merge' | 'enrich',
): Promise<'done' | 'skipped' | 'missing'> {
  return withTransaction(async (tx) => {
    const lead = await LeadModel.findOne({ _id: leadId, mergedInto: null }).session(tx.session);
    if (!lead) return 'missing';
    if (kind === 'merge' && lead.importKeys.includes(key)) return 'skipped';
    const now = new Date();
    const set: Record<string, unknown> = fillGaps(lead, {
      phones: r.phones,
      emails: r.emails,
      tags: r.tags,
      projectInterestIds: ctx.body.projectId ? [ctx.body.projectId] : [],
      budgetMin: r.budgetMin,
      budgetMax: r.budgetMax,
      locationPreference: r.locationPreference,
      flatSize: r.flatSize,
      purpose: r.purpose,
      timeline: r.timeline,
      paymentMode: r.paymentMode,
      sourceDetail: sourceDetailOf(ctx, r),
    });
    set.customFields = addCustom(lead.customFields ?? {}, r.customFields);
    set.lastActivityAt = now;
    if (r.metaLeadId && !lead.metaLeadId) {
      const taken = await LeadModel.exists({ metaLeadId: r.metaLeadId })
        .setOptions({ withDeleted: true })
        .session(tx.session);
      if (!taken) set.metaLeadId = r.metaLeadId;
    }
    // Consent is only filled in where none was ever recorded.
    const consent = consentOf(ctx, now);
    if (!lead.consent.timestamp && consent.timestamp) set.consent = consent;

    await LeadModel.updateOne(
      { _id: lead._id },
      {
        $set: set,
        $addToSet: { importKeys: key },
        ...(kind === 'merge' ? { $inc: { duplicateCount: 1 } } : {}),
      },
      { session: tx.session },
    );

    const touch = touchOf(ctx, r, now);
    const doc = await LeadAttributionModel.findOne({ leadId: lead._id }).session(tx.session).lean();
    const touchpoints = [...(doc?.touchpoints ?? []), touch].sort(
      (a, b) => a.at.getTime() - b.at.getTime(),
    );
    let firstTouch = doc?.firstTouch ?? touch;
    // A first touch that says nothing about any ad learns it from the file; its own values stay.
    if (kind === 'enrich' && isBare(firstTouch))
      firstTouch = { ...r.touch, ...firstTouch } as TouchDoc;
    await LeadAttributionModel.updateOne(
      { leadId: lead._id },
      {
        $set: {
          firstTouch,
          lastTouch: touchpoints[touchpoints.length - 1],
          touchpoints: touchpoints.slice(-MAX_TOUCHPOINTS),
        },
      },
      { upsert: true, session: tx.session },
    );

    await LeadActivityModel.create(
      [
        {
          leadId: lead._id,
          type: 'note',
          summary:
            kind === 'enrich'
              ? 'Ad attribution added from an imported file.'
              : `Duplicate submission received (source: ${ctx.body.source}). Details were merged into this lead.`,
          occurredAt: now,
          actorId: oid(ctx.actorId),
          system: true,
        },
        ...noteDocs(ctx, lead._id, r.notes, r.createdAt ? new Date(r.createdAt) : now),
      ],
      { session: tx.session, ordered: true },
    );
    return 'done';
  });
}
