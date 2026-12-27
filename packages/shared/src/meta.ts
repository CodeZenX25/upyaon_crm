/** Meta Lead Ads integration: request/response schemas shared by the API and the web app. */
import { z } from 'zod';
import type { LeadImportField, LeadImportMapping } from './lead-import-columns';

/** Meta ids are long digit strings. Never numbers: they can exceed Number.MAX_SAFE_INTEGER. */
export const MetaIdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,40}$/, 'must be a numeric Meta id');

/** Lead fields an answer of a Meta form can fill. Everything else is kept as extra information. */
export const META_FORM_FIELDS = [
  'name',
  'phone',
  'phone2',
  'email',
  'budgetMin',
  'budgetMax',
  'locationPreference',
  'flatSize',
  'purpose',
  'timeline',
  'paymentMode',
  'notes',
] as const satisfies readonly LeadImportField[];
export const MetaFormFieldSchema = z.enum(META_FORM_FIELDS);
export type MetaFormField = z.infer<typeof MetaFormFieldSchema>;
export type MetaFormMapping = Pick<LeadImportMapping, MetaFormField>;

const QuestionKey = z.string().trim().min(1).max(500);

export const ConnectMetaPageBodySchema = z.object({
  pageId: MetaIdSchema,
  appId: MetaIdSchema,
  accessToken: z.string().trim().min(20).max(2000).regex(/^\S+$/, 'must not contain spaces'),
});
export type ConnectMetaPageBody = z.infer<typeof ConnectMetaPageBodySchema>;

export const UpdateMetaFormBodySchema = z.object({
  /** lead field -> question key. Questions left out are stored as extra information. */
  mapping: z
    .partialRecord(MetaFormFieldSchema, QuestionKey)
    .refine((m) => typeof m.phone === 'string', {
      message: 'phone must be mapped',
      path: ['phone'],
    })
    .refine((m) => new Set(Object.values(m)).size === Object.keys(m).length, {
      message: 'a question can fill only one lead field',
    }),
  /** True only if the form's own text asks people to agree to this. */
  consentMarketing: z.boolean(),
  consentWhatsapp: z.boolean(),
});
export type UpdateMetaFormBody = z.infer<typeof UpdateMetaFormBodySchema>;

export const META_CONNECTION_STATUSES = ['active', 'invalid'] as const;

export const MetaSyncRunSchema = z.object({
  status: z.enum(['running', 'completed', 'failed']),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  formsChecked: z.number(),
  leadsChecked: z.number(),
  /** Leads Meta has and the CRM did not: queued for import by this run. */
  missing: z.number(),
  errorCode: z.string().nullable(),
});
export type MetaSyncRun = z.infer<typeof MetaSyncRunSchema>;

/** The access token is write-only: it never appears in any response. */
export const MetaConnectionSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  pageName: z.string().nullable(),
  appId: z.string(),
  status: z.enum(META_CONNECTION_STATUSES),
  /** Null = does not expire. */
  tokenExpiresAt: z.string().nullable(),
  tokenExpiringSoon: z.boolean(),
  tokenCheckedAt: z.string().nullable(),
  scopes: z.array(z.string()),
  webhookSubscribed: z.boolean(),
  lastReconciledAt: z.string().nullable(),
  lastRun: MetaSyncRunSchema.nullable(),
});
export type MetaConnection = z.infer<typeof MetaConnectionSchema>;

export const META_EVENT_STATUSES = ['received', 'processed', 'ignored'] as const;

export const MetaHealthSchema = z.object({
  /** Names of environment variables that still have to be set. Never their values. */
  missingConfig: z.array(z.string()),
  webhookUrl: z.string(),
  connections: z.array(MetaConnectionSchema),
  lastEvent: z
    .object({
      receivedAt: z.string(),
      status: z.enum(META_EVENT_STATUSES),
      origin: z.enum(['webhook', 'reconciliation']),
      formId: z.string().nullable(),
    })
    .nullable(),
  pendingJobs: z.number(),
  failedJobs: z.number(),
});
export type MetaHealth = z.infer<typeof MetaHealthSchema>;

/** Why a lead could not be imported. Stable codes; the UI translates them. */
export const META_JOB_ERRORS = [
  'NO_CONNECTION',
  'TOKEN_INVALID',
  'RATE_LIMITED',
  'GRAPH_REJECTED',
  'GRAPH_UNAVAILABLE',
  'NOT_CONFIGURED',
  'NO_VALID_PHONE',
  'INVALID_RESPONSE',
  'TIMEOUT',
  'OTHER',
] as const;
export type MetaJobError = (typeof META_JOB_ERRORS)[number];

export const MetaFailedJobSchema = z.object({
  id: z.string(),
  leadgenId: z.string(),
  error: z.enum(META_JOB_ERRORS),
  attempts: z.number(),
  failedAt: z.string(),
});
export type MetaFailedJob = z.infer<typeof MetaFailedJobSchema>;
export const MetaRetryResultSchema = z.object({ retried: z.number() });

export const MetaFormSchema = z.object({
  id: z.string(),
  formId: z.string(),
  pageId: z.string(),
  name: z.string().nullable(),
  questions: z.array(z.object({ key: z.string(), label: z.string().nullable() })),
  mapping: z.partialRecord(MetaFormFieldSchema, z.string()),
  /** False while the mapping is the automatic guess nobody has confirmed. */
  reviewed: z.boolean(),
  consentMarketing: z.boolean(),
  consentWhatsapp: z.boolean(),
  updatedAt: z.string(),
});
export type MetaForm = z.infer<typeof MetaFormSchema>;
