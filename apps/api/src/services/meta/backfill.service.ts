/**
 * One-off repair of leads that the Meta import created before it recorded consent and cleaned the
 * answers. Dry run unless `apply` is set. Running it again changes nothing.
 */
import type { ClientSession, Types } from 'mongoose';
import { LEAD_ANSWER_FIELDS } from '@re-crm/shared';
import type { LeadExtraAnswer, MetaFormMapping } from '@re-crm/shared';
import { requirePermission } from '../../lib/auth/rbac';
import type { Actor } from '../../lib/auth/rbac';
import { withTransaction } from '../../lib/db';
import { AuditLogModel } from '../../models/audit-log.model';
import { LeadAttributionModel } from '../../models/lead-attribution.model';
import { LeadModel } from '../../models/lead.model';
import type { LeadDoc } from '../../models/lead.model';
import { MetaFormModel } from '../../models/meta-form.model';
import type { MetaFormDoc } from '../../models/meta-form.model';
import { recordAudit } from '../audit.service';
import type { RequestMeta } from '../audit.service';
import { addAnswers } from '../lead-merge';
import { interpretAnswers, toExtraAnswer } from './answers';
import { META_LEADGEN_ORIGIN } from './leadgen.service';
import { META_FORM_CONSENT_SOURCE, mappingFor } from './map-lead';

const BATCH = 200;
export const BACKFILL_EXAMPLES = 5;

type Row = LeadDoc & { _id: Types.ObjectId };
/** The last time the person sent a Meta form, from the lead's attribution. */
interface FormSubmission {
  at: Date;
  formId: string | null;
}

export interface BackfillExample {
  leadId: string;
  consent: { before: string; after: string } | null;
  answers: Array<{ key: string; label: string; before: string; after: string }>;
  /** Lead fields that were empty and are filled from an answer. */
  fields: Record<string, string | number>;
}

export interface BackfillResult {
  applied: boolean;
  /** Leads the Meta import created or added to. */
  checked: number;
  /** Leads that would change (dry run) or were changed. */
  changed: number;
  consentChanged: number;
  answersChanged: number;
  examples: BackfillExample[];
}

interface Plan {
  set: Record<string, unknown>;
  consent: boolean;
  answers: LeadExtraAnswer[];
  fields: Record<string, string | number>;
}

/** Old leads kept answers as object keys, where "." and "$" had to be replaced. */
const storedKey = (key: string) => key.replace(/[.$]/g, '_').slice(0, 200);

export function planBackfill(
  lead: Row,
  sent: FormSubmission,
  form: Pick<MetaFormDoc, 'mapping' | 'reviewed'> | null,
): Plan | null {
  const plan: Plan = { set: {}, consent: false, answers: [], fields: {} };

  // Only where no statement was ever recorded: a later "no" by a person stays a "no".
  if (!lead.consent?.timestamp) {
    plan.consent = true;
    plan.set.consent = {
      marketing: true,
      whatsapp: lead.consent?.whatsapp ?? false,
      timestamp: sent.at,
      source: META_FORM_CONSENT_SOURCE,
      formId: sent.formId,
    };
  } else if (
    lead.consent.source === META_FORM_CONSENT_SOURCE &&
    !lead.consent.formId &&
    sent.formId
  ) {
    plan.consent = true;
    plan.set['consent.formId'] = sent.formId;
  }

  const raw = Object.entries(lead.customFields ?? {}).map(([key, value]) => ({
    key,
    value: String(value),
  }));
  if (raw.length > 0) {
    const wanted = mappingFor(
      form,
      raw.map((a) => a.key),
    );
    const mapping: MetaFormMapping = {};
    for (const f of LEAD_ANSWER_FIELDS) {
      const key = wanted[f];
      if (key) mapping[f] = storedKey(key);
    }
    const read = interpretAnswers(raw, mapping);
    plan.answers = [...read.answers, ...read.rest.map((a) => toExtraAnswer(a))];
    plan.set.customFields = {};
    plan.set.extraAnswers = addAnswers(lead.extraAnswers, plan.answers);

    // Fill gaps only; what people entered wins. Budgets go as a pair so min never exceeds max.
    const { budgetMin, budgetMax, ...single } = read.fields;
    if (lead.budgetMin == null && lead.budgetMax == null) {
      if (budgetMin !== null) plan.fields.budgetMin = budgetMin;
      if (budgetMax !== null) plan.fields.budgetMax = budgetMax;
    }
    for (const [f, value] of Object.entries(single))
      if (value !== null && lead[f as keyof typeof single] == null) plan.fields[f] = value;
    Object.assign(plan.set, plan.fields);
  }
  return Object.keys(plan.set).length > 0 ? plan : null;
}

/** Leads the import itself handled, with their last form. File imports are not in here. */
async function submissionsOf(ids: Types.ObjectId[]): Promise<Map<string, FormSubmission>> {
  const [audits, attributions] = await Promise.all([
    AuditLogModel.find({
      targetType: 'lead',
      targetId: { $in: ids.map(String) },
      action: { $in: ['lead.created', 'lead.duplicate_merged'] },
      ip: META_LEADGEN_ORIGIN,
    })
      .select('targetId')
      .lean(),
    LeadAttributionModel.find({ leadId: { $in: ids } })
      .select('leadId touchpoints')
      .lean(),
  ]);
  const handled = new Set(audits.map((a) => a.targetId));
  const out = new Map<string, FormSubmission>();
  for (const a of attributions) {
    const id = String(a.leadId);
    const touch = a.touchpoints
      .filter((t) => t.source === 'meta_lead_ad')
      .sort((x, y) => x.at.getTime() - y.at.getTime())
      .at(-1);
    if (touch && handled.has(id)) out.set(id, { at: touch.at, formId: touch.formId ?? null });
  }
  return out;
}

/** Examples end up on a terminal: hide e-mail addresses and phone numbers typed into an answer. */
const mask = (s: string) =>
  s
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?[\d০-৯][\d০-৯\s().-]{7,}[\d০-৯]/g, '[number]')
    .slice(0, 200);

const describeConsent = (c: LeadDoc['consent'] | undefined): string =>
  c?.timestamp
    ? `marketing=${c.marketing}, source=${c.source}, form=${c.formId ?? '-'}, at=${c.timestamp.toISOString()}`
    : 'none recorded';

const toExample = (lead: Row, plan: Plan): BackfillExample => ({
  leadId: String(lead._id),
  consent: plan.consent
    ? {
        before: describeConsent(lead.consent),
        after: describeConsent({
          ...lead.consent,
          ...((plan.set.consent as LeadDoc['consent'] | undefined) ?? {
            formId: plan.set['consent.formId'] as string,
          }),
        }),
      }
    : null,
  answers: plan.answers.map((a) => ({
    key: a.key,
    label: a.label,
    before: mask(a.rawValue),
    after: mask(a.value),
  })),
  fields: plan.fields,
});

/** Read the lead again and write it with its audit entry, all or nothing. */
const applyOne = (
  actor: Actor,
  id: Types.ObjectId,
  sent: FormSubmission,
  form: MetaFormDoc | null,
  meta: RequestMeta,
): Promise<Plan | null> =>
  withTransaction(async ({ session }: { session: ClientSession }) => {
    const lead = await LeadModel.findOne({ _id: id, mergedInto: null })
      .session(session)
      .lean<Row>();
    const plan = lead && planBackfill(lead, sent, form);
    if (!plan) return null;
    await LeadModel.updateOne({ _id: id }, { $set: plan.set }, { session, runValidators: true });
    await recordAudit(
      {
        action: 'lead.meta_backfilled',
        actorId: actor.id,
        targetType: 'lead',
        targetId: String(id),
        metadata: {
          consent: plan.consent,
          formId: sent.formId,
          answers: plan.answers.length,
          fields: Object.keys(plan.fields),
        },
      },
      meta,
      session,
    );
    return plan;
  });

export async function backfillMetaLeads(
  actor: Actor,
  options: { apply: boolean },
  meta: RequestMeta,
): Promise<BackfillResult> {
  requirePermission(actor, 'settings:manage');
  const result: BackfillResult = {
    applied: options.apply,
    checked: 0,
    changed: 0,
    consentChanged: 0,
    answersChanged: 0,
    examples: [],
  };
  const forms = new Map<string, MetaFormDoc | null>();
  const formOf = async (formId: string | null): Promise<MetaFormDoc | null> => {
    if (!formId) return null;
    if (!forms.has(formId)) forms.set(formId, await MetaFormModel.findOne({ formId }).lean());
    return forms.get(formId) ?? null;
  };

  let after: Types.ObjectId | null = null;
  for (;;) {
    const leads: Row[] = await LeadModel.find({
      ...(after ? { _id: { $gt: after } } : {}),
      importKeys: /^meta:/,
      mergedInto: null,
    })
      .sort({ _id: 1 })
      .limit(BATCH)
      .lean<Row[]>();
    if (leads.length === 0) return result;
    after = (leads[leads.length - 1] as Row)._id;

    const sentBy = await submissionsOf(leads.map((l) => l._id));
    for (const lead of leads) {
      const sent = sentBy.get(String(lead._id));
      if (!sent) continue;
      result.checked += 1;
      const form = await formOf(sent.formId);
      let plan = planBackfill(lead, sent, form);
      if (plan && options.apply) plan = await applyOne(actor, lead._id, sent, form, meta);
      if (!plan) continue;
      result.changed += 1;
      if (plan.consent) result.consentChanged += 1;
      if (plan.answers.length > 0) result.answersChanged += 1;
      if (result.examples.length < BACKFILL_EXAMPLES) result.examples.push(toExample(lead, plan));
    }
  }
}
