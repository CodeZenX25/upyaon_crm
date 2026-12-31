import { z } from 'zod';
import { EmailSchema, ObjectIdSchema } from './auth';
import { LEAD_SOURCES, LEAD_STAGES, LeadSourceSchema, LeadStageSchema } from './enums';
import type { LeadStage } from './enums';
import { normalizePhone } from './phone';

// ---- small enums -------------------------------------------------------------------------------
export const LEAD_PURPOSES = ['own_use', 'investment', 'rental', 'other'] as const;
export const LeadPurposeSchema = z.enum(LEAD_PURPOSES);
export type LeadPurpose = z.infer<typeof LeadPurposeSchema>;

export const LEAD_TIMELINES = [
  'immediate',
  'within_3_months',
  'within_6_months',
  'within_12_months',
  'later',
  'unknown',
] as const;
export const LeadTimelineSchema = z.enum(LEAD_TIMELINES);
export type LeadTimeline = z.infer<typeof LeadTimelineSchema>;

export const PAYMENT_MODES = ['cash', 'bank_loan', 'installment', 'mixed', 'unknown'] as const;
export const PaymentModeSchema = z.enum(PAYMENT_MODES);
export type PaymentMode = z.infer<typeof PaymentModeSchema>;

export const LOST_REASONS = [
  'not_interested',
  'budget',
  'location',
  'bought_elsewhere',
  'no_response',
  'invalid_contact',
  'duplicate',
  'spam',
  'timing',
  'other',
] as const;
export const LostReasonSchema = z.enum(LOST_REASONS);
export type LostReason = z.infer<typeof LostReasonSchema>;

export const ASSIGNMENT_STRATEGIES = ['round_robin', 'by_project', 'by_load', 'manual'] as const;
export const AssignmentStrategySchema = z.enum(ASSIGNMENT_STRATEGIES);
export type AssignmentStrategy = z.infer<typeof AssignmentStrategySchema>;

export const ACTIVITY_TYPES = ['call', 'whatsapp', 'sms', 'email', 'note', 'visit'] as const;
export const ActivityTypeSchema = z.enum(ACTIVITY_TYPES);
export type ActivityType = z.infer<typeof ActivityTypeSchema>;

export const ACTIVITY_DIRECTIONS = ['outbound', 'inbound'] as const;
export const ActivityDirectionSchema = z.enum(ACTIVITY_DIRECTIONS);

/** Which outcomes make sense for each activity type. A note has none. */
export const ACTIVITY_OUTCOMES_BY_TYPE: Readonly<Record<ActivityType, readonly string[]>> = {
  call: [
    'connected',
    'no_answer',
    'busy',
    'switched_off',
    'wrong_number',
    'callback_requested',
    'interested',
    'not_interested',
  ],
  whatsapp: ['sent', 'delivered', 'replied', 'no_reply', 'interested', 'not_interested'],
  sms: ['sent', 'delivered', 'failed', 'replied'],
  email: ['sent', 'replied', 'bounced', 'no_reply'],
  note: [],
  visit: ['scheduled', 'completed', 'no_show', 'rescheduled', 'cancelled'],
};
export const ACTIVITY_OUTCOMES = [
  ...new Set(Object.values(ACTIVITY_OUTCOMES_BY_TYPE).flat()),
] as readonly string[];

/** Activity types that count as "we tried to reach the lead" for firstContactedAt. */
export const CONTACT_ACTIVITY_TYPES: readonly ActivityType[] = [
  'call',
  'whatsapp',
  'sms',
  'email',
  'visit',
];

// ---- field schemas -----------------------------------------------------------------------------
const trimmed = (max: number, min = 1) => z.string().trim().min(min).max(max);
const IsoDateTimeSchema = z
  .string()
  .refine(
    (v) => /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)),
    'must be a date and time',
  );
const MoneySchema = z.number().int().min(0).max(1_000_000_000_000);
const TagSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(30)
  // \p{M}: Bangla vowel signs are combining marks, not letters.
  .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ -]*$/u, 'only letters, numbers, spaces, - and _');

const unique = <T>(arr: T[]): T[] => [...new Set(arr)];

/** One phone as sent by a client: a plain string, or an object that can mark the primary. */
export const PhoneInputSchema = z.union([
  z.string(),
  z.object({ number: z.string(), primary: z.boolean().optional() }),
]);

export interface NormalizedPhone {
  e164: string;
  primary: boolean;
  suspicious: boolean;
}

/**
 * 1-5 phones, each normalized to E.164 and de-duplicated. Exactly one is primary: the one marked
 * `primary`, otherwise the first. Invalid numbers fail validation with the path of the bad entry.
 */
export const PhonesInputSchema = z
  .array(PhoneInputSchema)
  .min(1)
  .max(5)
  .transform((items, ctx): NormalizedPhone[] => {
    const out: NormalizedPhone[] = [];
    let primaryMarked = 0;
    items.forEach((item, index) => {
      const number = typeof item === 'string' ? item : item.number;
      const wantsPrimary = typeof item === 'string' ? false : item.primary === true;
      const r = normalizePhone(number);
      if (!r.valid) {
        ctx.addIssue({ code: 'custom', path: [index], message: `invalid phone: ${r.reason}` });
        return;
      }
      if (wantsPrimary) primaryMarked += 1;
      const existing = out.find((p) => p.e164 === r.e164);
      if (existing) {
        existing.primary = existing.primary || wantsPrimary;
        return;
      }
      out.push({ e164: r.e164, primary: wantsPrimary, suspicious: r.suspicious });
    });
    if (primaryMarked > 1)
      ctx.addIssue({ code: 'custom', message: 'only one phone can be primary' });
    if (out.length > 0 && !out.some((p) => p.primary)) (out[0] as NormalizedPhone).primary = true;
    return out;
  });

export const ConsentInputSchema = z.object({
  marketing: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
  /** Where the consent was given: "meta_lead_form", "website_checkbox", "verbal". */
  source: trimmed(100).optional(),
});
export type ConsentInput = z.infer<typeof ConsentInputSchema>;

const UrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      const p = new URL(v).protocol;
      return p === 'https:' || p === 'http:';
    } catch {
      return false;
    }
  }, 'must be an http(s) URL');

/** Marketing attribution captured with a lead. Every field is optional; the server adds the time. */
export const TouchInputSchema = z.object({
  campaignId: trimmed(100).optional(),
  campaignName: trimmed(200).optional(),
  adsetId: trimmed(100).optional(),
  adsetName: trimmed(200).optional(),
  adId: trimmed(100).optional(),
  adName: trimmed(200).optional(),
  creativeId: trimmed(100).optional(),
  creativeName: trimmed(200).optional(),
  formId: trimmed(100).optional(),
  formName: trimmed(200).optional(),
  platform: trimmed(50).optional(),
  isOrganic: z.boolean().optional(),
  utmSource: trimmed(200).optional(),
  utmMedium: trimmed(200).optional(),
  utmCampaign: trimmed(200).optional(),
  utmTerm: trimmed(200).optional(),
  utmContent: trimmed(200).optional(),
  fbclid: trimmed(500).optional(),
  fbc: trimmed(500).optional(),
  fbp: trimmed(500).optional(),
  landingPage: UrlSchema.optional(),
});
export type TouchInput = z.infer<typeof TouchInputSchema>;

// ---- lead request bodies -----------------------------------------------------------------------
const budgetOrder = (v: { budgetMin?: number | null; budgetMax?: number | null }) =>
  v.budgetMin == null || v.budgetMax == null || v.budgetMin <= v.budgetMax;
const budgetOrderIssue = { message: 'budgetMin must not exceed budgetMax', path: ['budgetMax'] };

const LeadProfileFields = {
  projectInterestIds: z.array(ObjectIdSchema).max(20).transform(unique),
  budgetMin: MoneySchema.nullable(),
  budgetMax: MoneySchema.nullable(),
  locationPreference: trimmed(200).nullable(),
  flatSize: z.number().int().min(50).max(100_000).nullable(),
  purpose: LeadPurposeSchema.nullable(),
  timeline: LeadTimelineSchema.nullable(),
  paymentMode: PaymentModeSchema.nullable(),
  tags: z.array(TagSchema).max(10).transform(unique),
  nextFollowUpAt: IsoDateTimeSchema.nullable(),
};

export const CreateLeadBodySchema = z
  .object({
    name: trimmed(120),
    phones: PhonesInputSchema,
    emails: z.array(EmailSchema).max(5).transform(unique).default([]),
    source: LeadSourceSchema.default('manual'),
    sourceDetail: trimmed(200).nullable().optional(),
    projectInterestIds: LeadProfileFields.projectInterestIds.optional(),
    budgetMin: LeadProfileFields.budgetMin.optional(),
    budgetMax: LeadProfileFields.budgetMax.optional(),
    locationPreference: LeadProfileFields.locationPreference.optional(),
    flatSize: LeadProfileFields.flatSize.optional(),
    purpose: LeadProfileFields.purpose.optional(),
    timeline: LeadProfileFields.timeline.optional(),
    paymentMode: LeadProfileFields.paymentMode.optional(),
    tags: LeadProfileFields.tags.optional(),
    nextFollowUpAt: LeadProfileFields.nextFollowUpAt.optional(),
    consent: ConsentInputSchema.optional(),
    attribution: TouchInputSchema.optional(),
    /** Needs lead:assign. Without it (and with autoAssign) the assignment rules pick the owner. */
    ownerId: ObjectIdSchema.optional(),
    autoAssign: z.boolean().default(true),
  })
  .refine(budgetOrder, budgetOrderIssue)
  .refine((v) => v.source !== 'referral' || (v.sourceDetail ?? '').length > 0, {
    message: 'a referral needs sourceDetail (who referred the lead)',
    path: ['sourceDetail'],
  });
export type CreateLeadBody = z.output<typeof CreateLeadBodySchema>;
export type CreateLeadInput = z.input<typeof CreateLeadBodySchema>;

/** Stage and owner are changed through their own endpoints, never through PATCH. */
export const UpdateLeadBodySchema = z
  .object({
    name: trimmed(120),
    phones: PhonesInputSchema,
    emails: z.array(EmailSchema).max(5).transform(unique),
    sourceDetail: trimmed(200).nullable(),
    score: z.number().int().min(0).max(100),
    consent: ConsentInputSchema,
    ...LeadProfileFields,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' })
  .refine(budgetOrder, budgetOrderIssue);
export type UpdateLeadBody = z.output<typeof UpdateLeadBodySchema>;

export const AssignLeadBodySchema = z.object({ ownerId: ObjectIdSchema });
export type AssignLeadBody = z.infer<typeof AssignLeadBodySchema>;

export const BULK_ASSIGN_MAX = 200;
/** Either a named owner, or `auto: true` to let the assignment rules decide for each lead. */
export const BulkAssignBodySchema = z
  .object({
    leadIds: z.array(ObjectIdSchema).min(1).max(BULK_ASSIGN_MAX).transform(unique),
    ownerId: ObjectIdSchema.optional(),
    auto: z.literal(true).optional(),
  })
  .refine((v) => (v.ownerId ? 1 : 0) + (v.auto ? 1 : 0) === 1, {
    message: 'give either ownerId or auto: true',
    path: ['ownerId'],
  });
export type BulkAssignBody = z.infer<typeof BulkAssignBodySchema>;

export const MergeLeadsBodySchema = z.object({ sourceId: ObjectIdSchema });
export type MergeLeadsBody = z.infer<typeof MergeLeadsBodySchema>;

/** Lead fields a stage may require, and that a stage change may fill in. */
export const STAGE_FIELD_NAMES = [
  'ownerId',
  'lostReason',
  'nextFollowUpAt',
  'budgetMin',
  'budgetMax',
  'projectInterestIds',
  'locationPreference',
  'flatSize',
  'purpose',
  'timeline',
  'paymentMode',
  'emails',
] as const;
export const StageFieldNameSchema = z.enum(STAGE_FIELD_NAMES);
export type StageFieldName = z.infer<typeof StageFieldNameSchema>;

export const ChangeStageBodySchema = z.object({
  stage: LeadStageSchema,
  /**
   * The stage the person saw when they decided. If the lead has moved since, the call fails with
   * 409 instead of applying a decision made on old information. Optional: without it the move is
   * checked against whatever the stage is at that moment.
   */
  expectedStage: LeadStageSchema.optional(),
  lostReason: LostReasonSchema.optional(),
  note: trimmed(500).optional(),
  /** Values that satisfy the target stage's required fields, saved together with the move. */
  fields: z
    .object({
      nextFollowUpAt: LeadProfileFields.nextFollowUpAt,
      budgetMin: LeadProfileFields.budgetMin,
      budgetMax: LeadProfileFields.budgetMax,
      projectInterestIds: LeadProfileFields.projectInterestIds,
      locationPreference: LeadProfileFields.locationPreference,
      flatSize: LeadProfileFields.flatSize,
      purpose: LeadProfileFields.purpose,
      timeline: LeadProfileFields.timeline,
      paymentMode: LeadProfileFields.paymentMode,
    })
    .partial()
    .refine(budgetOrder, budgetOrderIssue)
    .optional(),
});
export type ChangeStageBody = z.infer<typeof ChangeStageBodySchema>;

export const AddActivityBodySchema = z
  .object({
    type: ActivityTypeSchema,
    direction: ActivityDirectionSchema.optional(),
    outcome: z.string().trim().max(40).optional(),
    durationSeconds: z.number().int().min(0).max(86_400).optional(),
    summary: trimmed(2000).optional(),
    occurredAt: IsoDateTimeSchema.optional(),
    projectId: ObjectIdSchema.optional(),
    /** Also schedule the next follow-up (or clear it with null). */
    nextFollowUpAt: IsoDateTimeSchema.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    const allowed = ACTIVITY_OUTCOMES_BY_TYPE[v.type];
    if (v.outcome !== undefined && !allowed.includes(v.outcome))
      ctx.addIssue({
        code: 'custom',
        path: ['outcome'],
        message: `outcome must be one of: ${allowed.join(', ') || '(none for notes)'}`,
      });
    if (v.durationSeconds !== undefined && v.type !== 'call' && v.type !== 'visit')
      ctx.addIssue({
        code: 'custom',
        path: ['durationSeconds'],
        message: 'only calls and visits have a duration',
      });
    if (v.type === 'note' && !v.summary)
      ctx.addIssue({ code: 'custom', path: ['summary'], message: 'a note needs text' });
    if (v.projectId !== undefined && v.type !== 'visit')
      ctx.addIssue({ code: 'custom', path: ['projectId'], message: 'only visits have a project' });
  });
export type AddActivityBody = z.infer<typeof AddActivityBodySchema>;

export const SavedFilterBodySchema = z.object({
  name: trimmed(60),
  /** A list query string such as "filter[stage]=new,contacted&sort=-createdAt". */
  query: z.string().trim().max(1000),
});
export type SavedFilterBody = z.infer<typeof SavedFilterBodySchema>;

// ---- pipeline config ---------------------------------------------------------------------------
export const PipelineStageSchema = z.object({
  key: LeadStageSchema,
  label: trimmed(60),
  /** Fields that must be filled before a lead can ENTER this stage. */
  requiredFields: z.array(StageFieldNameSchema).max(STAGE_FIELD_NAMES.length).transform(unique),
  /** Minutes a lead may sit in this stage before it counts as late. null = no SLA. */
  slaMinutes: z.number().int().min(1).max(525_600).nullable(),
  /** Stages a lead may move to from here. */
  allowedNext: z.array(LeadStageSchema).max(LEAD_STAGES.length).transform(unique),
});
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

/** `stages` is in pipeline order. Every stage key appears exactly once. */
export const PipelineConfigSchema = z
  .object({ stages: z.array(PipelineStageSchema).length(LEAD_STAGES.length) })
  .superRefine((v, ctx) => {
    const keys = v.stages.map((s) => s.key);
    for (const k of LEAD_STAGES)
      if (!keys.includes(k))
        ctx.addIssue({ code: 'custom', path: ['stages'], message: `stage "${k}" is missing` });
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: 'custom', path: ['stages'], message: 'stage keys must be unique' });
    v.stages.forEach((s, i) => {
      if (s.allowedNext.includes(s.key))
        ctx.addIssue({
          code: 'custom',
          path: ['stages', i, 'allowedNext'],
          message: 'a stage cannot lead to itself',
        });
    });
  });
export type PipelineConfigBody = z.infer<typeof PipelineConfigSchema>;

const STAGE_LABELS: Readonly<Record<LeadStage, string>> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  site_visit_scheduled: 'Site Visit Scheduled',
  site_visit_done: 'Site Visit Done',
  negotiation: 'Negotiation',
  booking: 'Booking',
  sold: 'Sold',
  lost: 'Lost',
  nurture: 'Nurture',
};

/**
 * The pipeline a fresh install starts with. Moves are mostly forward by one or two steps, a
 * lead can always be parked in Nurture or closed as Lost, Lost can be reopened, Sold is final.
 */
export const DEFAULT_PIPELINE: PipelineConfigBody = {
  stages: [
    {
      key: 'new',
      requiredFields: [],
      slaMinutes: 15,
      allowedNext: ['contacted', 'lost', 'nurture'],
    },
    {
      key: 'contacted',
      requiredFields: ['ownerId'],
      slaMinutes: 1_440,
      allowedNext: ['qualified', 'lost', 'nurture'],
    },
    {
      key: 'qualified',
      requiredFields: ['budgetMax', 'projectInterestIds'],
      slaMinutes: 2_880,
      allowedNext: ['site_visit_scheduled', 'negotiation', 'lost', 'nurture'],
    },
    {
      key: 'site_visit_scheduled',
      requiredFields: ['nextFollowUpAt'],
      slaMinutes: 1_440,
      allowedNext: ['site_visit_done', 'qualified', 'lost', 'nurture'],
    },
    {
      key: 'site_visit_done',
      requiredFields: [],
      slaMinutes: 2_880,
      allowedNext: ['negotiation', 'site_visit_scheduled', 'lost', 'nurture'],
    },
    {
      key: 'negotiation',
      requiredFields: [],
      slaMinutes: 10_080,
      allowedNext: ['booking', 'site_visit_scheduled', 'lost', 'nurture'],
    },
    {
      key: 'booking',
      requiredFields: ['projectInterestIds'],
      slaMinutes: 10_080,
      allowedNext: ['sold', 'negotiation', 'lost'],
    },
    { key: 'sold', requiredFields: [], slaMinutes: null, allowedNext: [] },
    {
      key: 'lost',
      requiredFields: ['lostReason'],
      slaMinutes: null,
      allowedNext: ['contacted', 'nurture'],
    },
    {
      key: 'nurture',
      requiredFields: ['nextFollowUpAt'],
      slaMinutes: 43_200,
      allowedNext: ['contacted', 'qualified', 'lost'],
    },
  ].map((s) => ({ ...s, label: STAGE_LABELS[s.key as LeadStage] })) as PipelineConfigBody['stages'],
};

/** Stages where a lead is finished: no SLA clock, not counted as open work. */
export const CLOSED_STAGES: readonly LeadStage[] = ['sold', 'lost'];
export const isOpenStage = (stage: LeadStage): boolean => !CLOSED_STAGES.includes(stage);

export interface TransitionCheck {
  ok: boolean;
  /** Required fields still empty after applying the stage change's own values. */
  missing: StageFieldName[];
  reason?: 'same_stage' | 'not_allowed';
}

/** Pure check used by the API and by UIs that want to grey out moves. `has` says if a field is filled. */
export function checkTransition(
  config: PipelineConfigBody,
  from: LeadStage,
  to: LeadStage,
  has: (field: StageFieldName) => boolean,
): TransitionCheck {
  if (from === to) return { ok: false, missing: [], reason: 'same_stage' };
  const fromStage = config.stages.find((s) => s.key === from);
  if (!fromStage?.allowedNext.includes(to))
    return { ok: false, missing: [], reason: 'not_allowed' };
  const toStage = config.stages.find((s) => s.key === to);
  // Lost always needs a reason, whatever the configuration says.
  const required = unique([
    ...(toStage?.requiredFields ?? []),
    ...(to === 'lost' ? ['lostReason' as const] : []),
  ]);
  const missing = required.filter((f) => !has(f));
  return { ok: missing.length === 0, missing };
}

// ---- assignment config -------------------------------------------------------------------------
export const AssignmentRuleSchema = z
  .object({
    id: trimmed(64).optional(),
    name: trimmed(60),
    enabled: z.boolean().default(true),
    /** What to do with a matching lead. manual = leave it unassigned for a manager. */
    strategy: AssignmentStrategySchema,
    match: z
      .object({
        sources: z.array(LeadSourceSchema).max(LEAD_SOURCES.length).transform(unique).optional(),
        projectIds: z.array(ObjectIdSchema).max(50).transform(unique).optional(),
      })
      .default({}),
    /** Agents to choose from. Empty = every active agent (in `teamId` when set). */
    agentIds: z.array(ObjectIdSchema).max(200).transform(unique).default([]),
    teamId: ObjectIdSchema.nullable().default(null),
    /** by_load only: agents at or above this many open leads are skipped. */
    maxOpenLeads: z.number().int().min(1).max(100_000).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.strategy === 'by_project' && !(v.match.projectIds && v.match.projectIds.length > 0))
      ctx.addIssue({
        code: 'custom',
        path: ['match', 'projectIds'],
        message: 'by_project needs at least one project',
      });
  });
export type AssignmentRule = z.output<typeof AssignmentRuleSchema>;

export const AssignmentConfigSchema = z.object({
  /** Master switch for assigning on create. Off = new leads wait for a manager. */
  enabled: z.boolean(),
  /** Used when no rule matches. by_project here behaves like round_robin. */
  defaultStrategy: AssignmentStrategySchema,
  /** Evaluated in order; the first enabled rule that matches decides. */
  rules: z.array(AssignmentRuleSchema).max(50),
});
export type AssignmentConfigBody = z.output<typeof AssignmentConfigSchema>;

export const DEFAULT_ASSIGNMENT_CONFIG: AssignmentConfigBody = {
  enabled: true,
  defaultStrategy: 'round_robin',
  rules: [],
};

// ---- responses ---------------------------------------------------------------------------------
export const LeadPhoneSchema = z.object({
  e164: z.string(),
  primary: z.boolean(),
  suspicious: z.boolean(),
  verified: z.boolean(),
});

/** Lead fields that a question of a Meta form can fill after reading the answer's meaning. */
export const LEAD_ANSWER_FIELDS = [
  'timeline',
  'budgetMin',
  'budgetMax',
  'locationPreference',
  'flatSize',
] as const;
export type LeadAnswerField = (typeof LEAD_ANSWER_FIELDS)[number];

/** One answer of a Meta form, readable, next to exactly what Meta sent. */
export const LeadExtraAnswerSchema = z.object({
  /** Meta's own key and value, untouched. For debugging. */
  key: z.string(),
  rawValue: z.string(),
  label: z.string(),
  value: z.string(),
  /** The lead field this answer was read into; null = it is only extra information. */
  field: z.enum(LEAD_ANSWER_FIELDS).nullable(),
});
export type LeadExtraAnswer = z.infer<typeof LeadExtraAnswerSchema>;

export const LeadSchema = z.object({
  id: ObjectIdSchema,
  name: z.string(),
  phones: z.array(LeadPhoneSchema),
  primaryPhone: z.string().nullable(),
  emails: z.array(z.string()),
  source: LeadSourceSchema,
  sourceDetail: z.string().nullable(),
  stage: LeadStageSchema,
  stageEnteredAt: z.string(),
  score: z.number(),
  ownerId: z.string().nullable(),
  teamId: z.string().nullable(),
  projectInterestIds: z.array(z.string()),
  budgetMin: z.number().nullable(),
  budgetMax: z.number().nullable(),
  locationPreference: z.string().nullable(),
  flatSize: z.number().nullable(),
  purpose: LeadPurposeSchema.nullable(),
  timeline: LeadTimelineSchema.nullable(),
  paymentMode: PaymentModeSchema.nullable(),
  tags: z.array(z.string()),
  consent: z.object({
    /** Allows sending the lead's events to Meta. */
    marketing: z.boolean(),
    whatsapp: z.boolean(),
    timestamp: z.string().nullable(),
    source: z.string().nullable(),
    /** The Meta form it was given on, when it came from one. */
    formId: z.string().nullable(),
  }),
  phoneVerified: z.boolean(),
  lostReason: LostReasonSchema.nullable(),
  nextFollowUpAt: z.string().nullable(),
  firstContactedAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  assignedAt: z.string().nullable(),
  mergedInto: z.string().nullable(),
  duplicateCount: z.number(),
  createdBy: z.string().nullable(),
  metaLeadId: z.string().nullable(),
  /** Extra columns of an imported file, by header. */
  customFields: z.record(z.string(), z.string()),
  /** Answers of Meta lead forms. */
  extraAnswers: z.array(LeadExtraAnswerSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Lead = z.infer<typeof LeadSchema>;

export const TouchSchema = TouchInputSchema.extend({
  at: z.string(),
  source: LeadSourceSchema,
});
export type Touch = z.infer<typeof TouchSchema>;

export const AttributionSchema = z.object({
  leadId: z.string(),
  firstTouch: TouchSchema.nullable(),
  lastTouch: TouchSchema.nullable(),
  touchpoints: z.array(TouchSchema),
});
export type Attribution = z.infer<typeof AttributionSchema>;

export const StageHistoryEntrySchema = z.object({
  id: z.string(),
  leadId: z.string(),
  from: LeadStageSchema.nullable(),
  to: LeadStageSchema,
  actorId: z.string().nullable(),
  at: z.string(),
  /** How long the lead sat in the previous stage. */
  durationMs: z.number().nullable(),
  lostReason: LostReasonSchema.nullable(),
  note: z.string().nullable(),
});
export type StageHistoryEntry = z.infer<typeof StageHistoryEntrySchema>;

export const LeadDetailSchema = z.object({
  lead: LeadSchema,
  attribution: AttributionSchema.nullable(),
  stageHistory: z.array(StageHistoryEntrySchema),
  /** When the current stage's SLA runs out (null = none). */
  slaDueAt: z.string().nullable(),
  slaBreached: z.boolean(),
});
export type LeadDetail = z.infer<typeof LeadDetailSchema>;

export const CreateLeadResultSchema = z.object({
  /** null when the phone belongs to a lead the caller is not allowed to see (nothing is revealed). */
  lead: LeadSchema.nullable(),
  /** True when the phone already belonged to a lead: the data was merged into it. */
  duplicate: z.boolean(),
});
export type CreateLeadResult = z.infer<typeof CreateLeadResultSchema>;

export const ActivitySchema = z.object({
  id: z.string(),
  leadId: z.string(),
  type: ActivityTypeSchema,
  direction: ActivityDirectionSchema.nullable(),
  outcome: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  summary: z.string().nullable(),
  occurredAt: z.string(),
  actorId: z.string().nullable(),
  /** Written by the system (for example a duplicate submission), not by a person. */
  system: z.boolean(),
  projectId: z.string().nullable(),
  createdAt: z.string(),
});
export type Activity = z.infer<typeof ActivitySchema>;

export const SavedFilterSchema = z.object({
  id: z.string(),
  name: z.string(),
  query: z.string(),
  createdAt: z.string(),
});
export type SavedFilter = z.infer<typeof SavedFilterSchema>;

export const BulkAssignResultSchema = z.object({
  assigned: z.number(),
  failed: z.number(),
  results: z.array(
    z.object({
      leadId: z.string(),
      ok: z.boolean(),
      ownerId: z.string().nullable(),
      error: z.string().nullable(),
    }),
  ),
});
export type BulkAssignResult = z.infer<typeof BulkAssignResultSchema>;
