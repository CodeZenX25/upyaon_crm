/** Turn a Graph API lead into the input of the lead service. Pure. */
import {
  CreateLeadBodySchema,
  META_FORM_FIELDS,
  classifyMetaQuestion,
  cleanMetaText,
  guessLeadMapping,
  parseImportDate,
  validateLeadTable,
} from '@re-crm/shared';
import type { CreateLeadBody, LeadImportMapping, MetaFormMapping } from '@re-crm/shared';
import type { ExternalLead } from '../lead-merge';
import { interpretAnswers, toExtraAnswer } from './answers';
import type { GraphLead } from './graph';

export interface FormRules {
  name: string | null;
  mapping: MetaFormMapping;
  reviewed: boolean;
  consentWhatsapp: boolean;
}

export type MappedLead =
  | { kind: 'lead'; body: CreateLeadBody; external: ExternalLead; note: string | null }
  | { kind: 'test' }
  | { kind: 'no_phone' };

export function guessFormMapping(keys: readonly string[]): MetaFormMapping {
  const guess = guessLeadMapping(keys);
  const out = Object.fromEntries(
    META_FORM_FIELDS.flatMap((f) => (guess[f] ? [[f, guess[f]]] : [])),
  ) as MetaFormMapping;
  // Whole questions ("আপনি কবে নাগাদ ফ্ল্যাট কিনতে চান?") for what a plain column name did not give.
  const used = new Set(Object.values(out));
  for (const key of keys) {
    const field = used.has(key.trim()) ? null : classifyMetaQuestion(key);
    if (field && !out[field]) out[field] = key.trim();
  }
  return out;
}

/** The mapping people confirmed, or the guess while nobody has. */
export function mappingFor(
  form: Pick<FormRules, 'reviewed' | 'mapping'> | null,
  keys: readonly string[],
): MetaFormMapping {
  const guess = guessFormMapping(keys);
  return form?.reviewed ? { phone: guess.phone, ...form.mapping } : guess;
}

export const META_FORM_CONSENT_SOURCE = 'meta_lead_form';

/**
 * Sending a Meta lead form is the consent to marketing (`consent.marketing`), which is also what
 * lets the lead's events go back to Meta. One exception: a box on the form that the person left
 * unticked is a "no". WhatsApp still needs a form that asks for it. Only a "yes" is returned:
 * silence must not cancel consent given earlier.
 */
export function metaFormConsent(
  lead: Pick<GraphLead, 'custom_disclaimer_responses'>,
  form: Pick<FormRules, 'consentWhatsapp'> | null,
): CreateLeadBody['consent'] {
  const agreedToAll = (lead.custom_disclaimer_responses ?? []).every((d) =>
    ['1', 'true'].includes(String(d.is_checked ?? '')),
  );
  if (!agreedToAll) return undefined;
  return {
    marketing: true,
    ...(form?.consentWhatsapp ? { whatsapp: true } : {}),
    source: META_FORM_CONSENT_SOURCE,
  };
}

const MAX_ANSWER = 5000;
const NAME_COLUMN = '(name)';
const cut = (v: string | null | undefined, max: number) => v?.trim().slice(0, max) || undefined;

export function mapMetaLead(lead: GraphLead, form: FormRules | null, now: Date): MappedLead {
  const answers = new Map<string, { key: string; value: string }>();
  for (const f of lead.field_data) {
    const key = f.name.trim();
    const value = f.values.join(', ').slice(0, MAX_ANSWER);
    if (!key || !value.trim()) continue;
    const seen = answers.get(key.toLowerCase());
    if (seen) seen.value = `${seen.value}, ${value}`.slice(0, MAX_ANSWER);
    else answers.set(key.toLowerCase(), { key, value });
  }
  const list = [...answers.values()];
  // Leads made with Meta's testing tool.
  if (list.some((a) => a.value.trim().toLowerCase().startsWith('<test lead:')))
    return { kind: 'test' };

  const keys = list.map((a) => a.key);
  const wanted = mappingFor(form, keys);
  const mapping: MetaFormMapping = {};
  for (const field of META_FORM_FIELDS) {
    const key = wanted[field];
    if (key && answers.has(key.toLowerCase())) mapping[field] = key;
  }
  // The form changed since the mapping was made: still find the phone number.
  if (!mapping.phone) mapping.phone = guessFormMapping(keys).phone;

  // A lead must have a name. Forms may ask for it in two parts, or not at all.
  const take = (key: string | undefined): string | undefined => {
    const a = key ? answers.get(key.toLowerCase()) : undefined;
    if (a) answers.delete(a.key.toLowerCase());
    return a?.value.trim();
  };
  const name =
    take(mapping.name) ??
    ([take('first_name'), take('last_name')].filter(Boolean).join(' ') || 'Meta lead');

  const read = interpretAnswers([...answers.values()], mapping);
  // The rest goes through the import rules under short column names, so Meta's keys stay intact.
  const columnOf = new Map(read.rest.map((a, i) => [a.key.toLowerCase(), `q${i}`]));
  const table: LeadImportMapping = { name: NAME_COLUMN };
  for (const field of META_FORM_FIELDS) {
    const column = columnOf.get(mapping[field]?.toLowerCase() ?? '');
    if (field !== 'name' && column) table[field] = column;
  }
  const header = [NAME_COLUMN, ...read.rest.map((_, i) => `q${i}`)];
  const cells = [name.slice(0, 120), ...read.rest.map((a) => a.value)];
  const result = validateLeadTable([header, cells], {
    mapping: table,
    maxRows: 1,
    headerRow: 1,
    now,
  });
  const row = result.rows[0];
  if (!row) return { kind: 'no_phone' };

  // A note holds 2000 characters; keep a longer answer whole as well.
  const longNote = row.notes.length > 1 ? table.notes : undefined;
  const extra = read.rest.flatMap((a, i) => {
    const value = `q${i}` === longNote ? row.notes.join('') : row.customFields[`q${i}`];
    return value ? [toExtraAnswer({ key: a.key, value })] : [];
  });

  const at = parseImportDate(lead.created_time);
  const organic = String(lead.is_organic ?? '').toLowerCase();

  const body = CreateLeadBodySchema.parse({
    name: row.name,
    phones: row.phones.map((p) => ({ number: p.e164, primary: p.primary })),
    emails: row.emails,
    source: 'meta_lead_ad',
    sourceDetail: cut(lead.campaign_name, 200) ?? cut(form?.name, 200) ?? null,
    ...read.fields,
    purpose: row.purpose,
    paymentMode: row.paymentMode,
    consent: metaFormConsent(lead, form),
    attribution: {
      campaignId: cut(lead.campaign_id, 100),
      campaignName: cut(lead.campaign_name, 200),
      adsetId: cut(lead.adset_id, 100),
      adsetName: cut(lead.adset_name, 200),
      adId: cut(lead.ad_id, 100),
      adName: cut(lead.ad_name, 200),
      formId: cut(lead.form_id, 100),
      formName: cut(form?.name, 200),
      platform: cut(lead.platform, 50),
      isOrganic: organic === '' ? undefined : ['1', 'true'].includes(organic),
    },
  });
  return {
    kind: 'lead',
    body,
    note: row.notes[0] ? cleanMetaText(row.notes[0]) : null,
    external: {
      metaLeadId: lead.id,
      occurredAt: at && Date.parse(at) <= now.getTime() ? new Date(at) : now,
      formId: cut(lead.form_id, 100) ?? null,
      extraAnswers: [...read.answers, ...extra],
    },
  };
}
