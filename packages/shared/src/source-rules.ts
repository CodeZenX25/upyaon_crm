/** Source-based assignment: leads of one ad, ad set, campaign or form go to one agent. */
import { z } from 'zod';
import { ObjectIdSchema } from './auth';
import type { LeadStage } from './enums';

/** In evaluation order: the most specific source wins, whatever the priorities are. */
export const SOURCE_MATCH_TYPES = ['AD', 'ADSET', 'CAMPAIGN', 'FORM'] as const;
export const SourceMatchTypeSchema = z.enum(SOURCE_MATCH_TYPES);
export type SourceMatchType = z.infer<typeof SourceMatchTypeSchema>;

/** Which attribution field holds the id of each match type. */
export const SOURCE_ID_FIELD = {
  AD: 'adId',
  ADSET: 'adsetId',
  CAMPAIGN: 'campaignId',
  FORM: 'formId',
} as const satisfies Record<SourceMatchType, string>;
export const SOURCE_NAME_FIELD = {
  AD: 'adName',
  ADSET: 'adsetName',
  CAMPAIGN: 'campaignName',
  FORM: 'formName',
} as const satisfies Record<SourceMatchType, string>;

/** Who gets the lead when the rule's agent cannot take it. */
export const RULE_FALLBACKS = ['ROUND_ROBIN', 'MANAGER', 'UNASSIGNED'] as const;
export const RuleFallbackSchema = z.enum(RULE_FALLBACKS);
export type RuleFallback = z.infer<typeof RuleFallbackSchema>;

/** Meta exports write ids as "ag:123". People paste them like that, so drop the prefix. */
const SourceIdSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/^[a-z]{1,3}:/i, ''))
  .pipe(z.string().min(1).max(100));

const checkSourceId = (
  v: { matchType: SourceMatchType; metaId: string },
  ctx: z.core.$RefinementCtx,
) => {
  const meta = /^\d{1,40}$/.test(v.metaId);
  const websiteForm = v.matchType === 'FORM' && /^lf_[\w-]{10,40}$/.test(v.metaId);
  if (!meta && !websiteForm)
    ctx.addIssue({ code: 'custom', path: ['metaId'], message: 'must be a Meta id or a form key' });
};

const IsoDateTime = z.iso.datetime({ offset: true });
const ruleShape = {
  matchType: SourceMatchTypeSchema,
  metaId: SourceIdSchema,
  /** Snapshot for display. Left out: the server uses the name it knows. */
  metaName: z.string().trim().min(1).max(200).nullable(),
  agentId: ObjectIdSchema,
  /** Between rules for the same source, the lowest number is tried first. */
  priority: z.number().int().min(1).max(1000),
  active: z.boolean(),
  fallback: RuleFallbackSchema,
  validFrom: IsoDateTime.nullable(),
  validTo: IsoDateTime.nullable(),
};

export const SourceRuleBodySchema = z
  .object({
    ...ruleShape,
    metaName: ruleShape.metaName.default(null),
    priority: ruleShape.priority.default(100),
    active: ruleShape.active.default(true),
    validFrom: ruleShape.validFrom.default(null),
    validTo: ruleShape.validTo.default(null),
  })
  .superRefine((v, ctx) => {
    checkSourceId(v, ctx);
    if (v.validFrom && v.validTo && Date.parse(v.validFrom) >= Date.parse(v.validTo))
      ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'must be after validFrom' });
  });
export type SourceRuleBody = z.output<typeof SourceRuleBodySchema>;
export type SourceRuleInput = z.input<typeof SourceRuleBodySchema>;

/** Only what is sent changes (no defaults here). The server checks the combined result. */
export const UpdateSourceRuleBodySchema = z
  .object(ruleShape)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateSourceRuleBody = z.output<typeof UpdateSourceRuleBodySchema>;

export const AGENT_STATES = ['available', 'on_leave', 'unavailable'] as const;

export const SourceRuleSchema = z.object({
  id: z.string(),
  matchType: SourceMatchTypeSchema,
  metaId: z.string(),
  metaName: z.string().nullable(),
  agentId: z.string(),
  /** Null when the agent belongs to a team the reader does not manage. */
  agentName: z.string().nullable(),
  agentState: z.enum(AGENT_STATES).nullable(),
  priority: z.number(),
  active: z.boolean(),
  fallback: RuleFallbackSchema,
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  canEdit: z.boolean(),
});
export type SourceRule = z.infer<typeof SourceRuleSchema>;

/** An ad, form... that a rule can be made for. */
export const KnownSourceSchema = z.object({
  metaId: z.string(),
  name: z.string().nullable(),
  /** Tells apart two ads with one name. */
  campaignName: z.string().nullable(),
});
export type KnownSource = z.infer<typeof KnownSourceSchema>;

// ---- reports -----------------------------------------------------------------------------------
export const REPORT_DAYS = [7, 30, 90, 365] as const;
const Days = z.coerce.number().int().min(1).max(365).default(30);
export const UnmatchedQuerySchema = z.object({ days: Days });
export const AgentSourceQuerySchema = z.object({
  days: Days,
  by: SourceMatchTypeSchema.default('AD'),
});

export const UnmatchedSourceSchema = z.object({
  matchType: SourceMatchTypeSchema,
  metaId: z.string(),
  name: z.string().nullable(),
  campaignName: z.string().nullable(),
  leads: z.number(),
  /** Of those, how many are still open and have nobody. */
  unassigned: z.number(),
  lastLeadAt: z.string(),
});
export type UnmatchedSource = z.infer<typeof UnmatchedSourceSchema>;

export const AssignExistingBodySchema = z
  .object({
    matchType: SourceMatchTypeSchema,
    metaId: SourceIdSchema,
    agentId: ObjectIdSchema,
    /** Counts only, unless this is explicitly false. */
    dryRun: z.boolean().default(true),
  })
  .superRefine(checkSourceId);
export type AssignExistingBody = z.output<typeof AssignExistingBodySchema>;
export const AssignExistingResultSchema = z.object({
  dryRun: z.boolean(),
  matched: z.number(),
  assigned: z.number(),
});
export type AssignExistingResult = z.infer<typeof AssignExistingResultSchema>;

/** A lead counts as qualified once it has reached any of these, even if it was lost later. */
export const QUALIFIED_STAGES: readonly LeadStage[] = [
  'qualified',
  'site_visit_scheduled',
  'site_visit_done',
  'negotiation',
  'booking',
  'sold',
];

export const AgentSourceRowSchema = z.object({
  /** Null = nobody owns these leads. */
  agentId: z.string().nullable(),
  agentName: z.string().nullable(),
  sourceId: z.string(),
  sourceName: z.string().nullable(),
  leads: z.number(),
  qualified: z.number(),
  siteVisits: z.number(),
});
export type AgentSourceRow = z.infer<typeof AgentSourceRowSchema>;
