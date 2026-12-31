import type { Types } from 'mongoose';
import type {
  Activity,
  Attribution,
  Lead,
  LeadExtraAnswer,
  SavedFilter,
  StageHistoryEntry,
  Touch,
} from '@re-crm/shared';
import type { LeadActivityDoc } from '../models/lead-activity.model';
import type { LeadAttributionDoc, TouchDoc } from '../models/lead-attribution.model';
import type { LeadFilterDoc } from '../models/lead-filter.model';
import type { LeadDoc } from '../models/lead.model';
import type { StageHistoryDoc } from '../models/stage-history.model';

type Row<T> = T & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const id = (v: Types.ObjectId | null | undefined): string | null => (v ? String(v) : null);

/** Plain copies: a Mongoose subdocument must not be spread. Older leads have no such field. */
export const toAnswers = (answers: readonly LeadExtraAnswer[] | undefined): LeadExtraAnswer[] =>
  (answers ?? []).map((a) => ({
    key: a.key,
    rawValue: a.rawValue,
    label: a.label,
    value: a.value,
    field: a.field ?? null,
  }));

export function toLead(doc: Row<LeadDoc>): Lead {
  return {
    id: String(doc._id),
    name: doc.name,
    phones: doc.phones.map((p) => ({
      e164: p.e164,
      primary: p.primary,
      suspicious: p.suspicious,
      verified: p.verified,
    })),
    primaryPhone: doc.primaryPhone ?? null,
    emails: [...doc.emails],
    source: doc.source,
    sourceDetail: doc.sourceDetail ?? null,
    stage: doc.stage,
    stageEnteredAt: doc.stageEnteredAt.toISOString(),
    score: doc.score,
    ownerId: id(doc.ownerId),
    teamId: id(doc.teamId),
    projectInterestIds: doc.projectInterestIds.map(String),
    budgetMin: doc.budgetMin ?? null,
    budgetMax: doc.budgetMax ?? null,
    locationPreference: doc.locationPreference ?? null,
    flatSize: doc.flatSize ?? null,
    purpose: doc.purpose ?? null,
    timeline: doc.timeline ?? null,
    paymentMode: doc.paymentMode ?? null,
    tags: [...doc.tags],
    consent: {
      marketing: doc.consent?.marketing ?? false,
      whatsapp: doc.consent?.whatsapp ?? false,
      timestamp: iso(doc.consent?.timestamp),
      source: doc.consent?.source ?? null,
      formId: doc.consent?.formId ?? null,
    },
    phoneVerified: doc.phoneVerified,
    lostReason: doc.lostReason ?? null,
    nextFollowUpAt: iso(doc.nextFollowUpAt),
    firstContactedAt: iso(doc.firstContactedAt),
    lastActivityAt: iso(doc.lastActivityAt),
    assignedAt: iso(doc.assignedAt),
    mergedInto: id(doc.mergedInto),
    duplicateCount: doc.duplicateCount,
    createdBy: id(doc.createdBy),
    metaLeadId: doc.metaLeadId ?? null,
    customFields: { ...(doc.customFields ?? {}) },
    extraAnswers: toAnswers(doc.extraAnswers),
    createdAt: (doc.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (doc.updatedAt ?? new Date(0)).toISOString(),
  };
}

const TOUCH_TEXT_FIELDS = [
  'campaignId',
  'campaignName',
  'adsetId',
  'adsetName',
  'adId',
  'adName',
  'creativeId',
  'creativeName',
  'formId',
  'formName',
  'platform',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'utmTerm',
  'utmContent',
  'fbclid',
  'fbc',
  'fbp',
  'landingPage',
] as const;

/** Explicit field list: a Mongoose subdocument must not be spread (it carries internal state). */
export function toTouch(t: TouchDoc): Touch {
  const out: Record<string, unknown> = { at: t.at.toISOString(), source: t.source };
  for (const key of TOUCH_TEXT_FIELDS) {
    const v = t[key];
    if (typeof v === 'string') out[key] = v;
  }
  if (typeof t.isOrganic === 'boolean') out.isOrganic = t.isOrganic;
  return out as unknown as Touch;
}

export function toAttribution(doc: Row<LeadAttributionDoc>): Attribution {
  return {
    leadId: String(doc.leadId),
    firstTouch: doc.firstTouch ? toTouch(doc.firstTouch) : null,
    lastTouch: doc.lastTouch ? toTouch(doc.lastTouch) : null,
    touchpoints: doc.touchpoints.map(toTouch),
  };
}

export function toStageHistory(doc: Row<StageHistoryDoc>): StageHistoryEntry {
  return {
    id: String(doc._id),
    leadId: String(doc.leadId),
    from: doc.from ?? null,
    to: doc.to,
    actorId: id(doc.actorId),
    at: doc.at.toISOString(),
    durationMs: doc.durationMs ?? null,
    lostReason: doc.lostReason ?? null,
    note: doc.note ?? null,
  };
}

export function toActivity(doc: Row<LeadActivityDoc>): Activity {
  return {
    id: String(doc._id),
    leadId: String(doc.leadId),
    type: doc.type,
    direction: doc.direction ?? null,
    outcome: doc.outcome ?? null,
    durationSeconds: doc.durationSeconds ?? null,
    summary: doc.summary ?? null,
    occurredAt: doc.occurredAt.toISOString(),
    actorId: id(doc.actorId),
    system: doc.system,
    projectId: id(doc.projectId),
    createdAt: (doc.createdAt ?? new Date(0)).toISOString(),
  };
}

export function toSavedFilter(doc: Row<LeadFilterDoc>): SavedFilter {
  return {
    id: String(doc._id),
    name: doc.name,
    query: doc.query,
    createdAt: (doc.createdAt ?? new Date(0)).toISOString(),
  };
}
