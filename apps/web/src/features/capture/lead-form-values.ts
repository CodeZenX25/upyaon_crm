import type { FieldErrors, Resolver } from 'react-hook-form';
import {
  FORM_FIELD_KEYS,
  FORM_LOCKED_FIELDS,
  LeadFormBodySchema,
  type FormFieldKey,
  type LeadForm,
  type LeadFormBody,
  type UpdateLeadFormBody,
} from '@re-crm/shared';
import { translateIssue, type FieldTranslator } from '../../lib/zod-issues';

export interface FieldRow {
  key: FormFieldKey;
  enabled: boolean;
  required: boolean;
  label: string;
}

/** What the dialog edits. Everything is a string or boolean (HTML inputs). */
export interface LeadFormValues {
  name: string;
  status: 'active' | 'paused';
  projectId: string;
  consentText: string;
  consentWhatsapp: boolean;
  thankYouMessage: string;
  thankYouUrl: string;
  /** One origin per line. */
  originsText: string;
  captchaRequired: boolean;
  /** '' = no rule of its own: the general assignment rules apply. */
  assignStrategy: '' | 'round_robin' | 'by_load';
  agentIds: string[];
  fields: FieldRow[];
}

export const OPTIONAL_FIELD_KEYS = FORM_FIELD_KEYS.filter((k) => !FORM_LOCKED_FIELDS.includes(k));

export function defaultValues(
  form: LeadForm | null,
  labelOf: (key: FormFieldKey) => string,
  defaults: { consent: string; thanks: string },
): LeadFormValues {
  const byKey = new Map((form?.fields ?? []).map((f) => [f.key, f]));
  return {
    name: form?.name ?? '',
    status: form?.status ?? 'active',
    projectId: form?.projectId ?? '',
    consentText: form?.consentText ?? defaults.consent,
    consentWhatsapp: form?.consentWhatsapp ?? false,
    thankYouMessage: form?.thankYouMessage ?? defaults.thanks,
    thankYouUrl: form?.thankYouUrl ?? '',
    originsText: (form?.allowedOrigins ?? []).join('\n'),
    captchaRequired: form?.captchaRequired ?? false,
    assignStrategy: form?.assignment?.strategy ?? '',
    agentIds: [...(form?.assignment?.agentIds ?? [])],
    fields: FORM_FIELD_KEYS.map((key) => {
      const f = byKey.get(key);
      const locked = FORM_LOCKED_FIELDS.includes(key);
      return {
        key,
        enabled: locked || f !== undefined,
        required: locked || (f?.required ?? false),
        label: f?.label ?? labelOf(key),
      };
    }),
  };
}

/** The API body, still unvalidated (the shared schema is the judge). */
export function toBodyInput(v: LeadFormValues): unknown {
  return {
    name: v.name,
    status: v.status,
    projectId: v.projectId === '' ? null : v.projectId,
    fields: v.fields
      .filter((f) => f.enabled)
      .map((f) => ({ key: f.key, label: f.label, required: f.required })),
    consentText: v.consentText,
    consentWhatsapp: v.consentWhatsapp,
    thankYouMessage: v.thankYouMessage,
    thankYouUrl: v.thankYouUrl.trim() === '' ? null : v.thankYouUrl,
    allowedOrigins: v.originsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
    captchaRequired: v.captchaRequired,
    assignment: v.assignStrategy ? { strategy: v.assignStrategy, agentIds: v.agentIds } : null,
  };
}

export const toBody = (v: LeadFormValues): LeadFormBody => LeadFormBodySchema.parse(toBodyInput(v));

/**
 * The body for an edit. An untouched assignment rule is left out: most editors cannot see it, and
 * sending it back would fail the whole save once one of its agents has been deactivated.
 */
export function toUpdateBody(v: LeadFormValues, form: LeadForm): UpdateLeadFormBody {
  const { assignment, ...body } = toBody(v);
  const before = defaultValues(form, String, { consent: '', thanks: '' });
  const unchanged =
    v.assignStrategy === before.assignStrategy &&
    [...v.agentIds].sort().join() === [...before.agentIds].sort().join();
  return unchanged ? body : { ...body, assignment };
}

/** Validate with the same schema the server uses and map each issue to the field that shows it. */
export function leadFormResolver(t: FieldTranslator): Resolver<LeadFormValues> {
  return (values) => {
    const result = LeadFormBodySchema.safeParse(toBodyInput(values));
    if (result.success) return { values, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    for (const issue of result.error.issues) {
      const [head, index] = issue.path;
      let key = String(head ?? 'root');
      if (head === 'allowedOrigins') key = 'originsText';
      if (head === 'assignment') key = 'agentIds';
      if (head === 'fields' && typeof index === 'number') {
        const enabled = values.fields.filter((f) => f.enabled);
        const row = enabled[index];
        key = row ? `label:${row.key}` : 'root';
      }
      errors[key] ??= { type: issue.code, message: translateIssue(issue, t) };
    }
    return { values: {}, errors: errors as FieldErrors<LeadFormValues> };
  };
}
