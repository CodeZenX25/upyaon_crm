/** Turn a Graph API lead into the input of the lead service. Pure. */
import {
  CreateLeadBodySchema,
  META_FORM_FIELDS,
  guessLeadMapping,
  parseImportDate,
  validateLeadTable,
} from '@re-crm/shared';
import type { CreateLeadBody, MetaFormMapping } from '@re-crm/shared';
import type { ExternalLead } from '../lead-merge';
import type { GraphLead } from './graph';

export interface FormRules {
  name: string | null;
  mapping: MetaFormMapping;
  reviewed: boolean;
  consentMarketing: boolean;
  consentWhatsapp: boolean;
}

export type MappedLead =
  | { kind: 'lead'; body: CreateLeadBody; external: ExternalLead; note: string | null }
  | { kind: 'test' }
  | { kind: 'no_phone' };

export function guessFormMapping(keys: readonly string[]): MetaFormMapping {
  const guess = guessLeadMapping(keys);
  return Object.fromEntries(
    META_FORM_FIELDS.flatMap((f) => (guess[f] ? [[f, guess[f]]] : [])),
  ) as MetaFormMapping;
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

  const guess = guessFormMapping(list.map((a) => a.key));
  const wanted = form?.reviewed ? { phone: guess.phone, ...form.mapping } : guess;
  const mapping: Record<string, string> = {};
  for (const [field, key] of Object.entries(wanted))
    if (key && answers.has(key.toLowerCase())) mapping[field] = key;
  // The form changed since the mapping was made: still find the phone number.
  if (!mapping.phone && guess.phone) mapping.phone = guess.phone;

  // A lead must have a name. Forms may ask for it in two parts, or not at all.
  const take = (key: string | undefined): string | undefined => {
    const a = key ? answers.get(key.toLowerCase()) : undefined;
    if (a) answers.delete(a.key.toLowerCase());
    return a?.value.trim();
  };
  const name =
    take(mapping.name) ??
    ([take('first_name'), take('last_name')].filter(Boolean).join(' ') || 'Meta lead');
  mapping.name = NAME_COLUMN;

  const columns = [{ key: NAME_COLUMN, value: name.slice(0, 120) }, ...answers.values()];
  const result = validateLeadTable([columns.map((c) => c.key), columns.map((c) => c.value)], {
    mapping,
    maxRows: 1,
    headerRow: 1,
    now,
  });
  const row = result.rows[0];
  if (!row) return { kind: 'no_phone' };

  const agreedToAll = (lead.custom_disclaimer_responses ?? []).every((d) =>
    ['1', 'true'].includes(String(d.is_checked ?? '')),
  );
  const marketing = agreedToAll && form?.consentMarketing === true;
  const whatsapp = agreedToAll && form?.consentWhatsapp === true;
  const at = parseImportDate(lead.created_time);
  const organic = String(lead.is_organic ?? '').toLowerCase();

  const body = CreateLeadBodySchema.parse({
    name: row.name,
    phones: row.phones.map((p) => ({ number: p.e164, primary: p.primary })),
    emails: row.emails,
    source: 'meta_lead_ad',
    sourceDetail: cut(lead.campaign_name, 200) ?? cut(form?.name, 200) ?? null,
    budgetMin: row.budgetMin,
    budgetMax: row.budgetMax,
    locationPreference: row.locationPreference,
    flatSize: row.flatSize,
    purpose: row.purpose,
    timeline: row.timeline,
    paymentMode: row.paymentMode,
    // Only a "yes" is a statement. Silence must not cancel consent given earlier.
    consent:
      marketing || whatsapp
        ? {
            ...(marketing ? { marketing } : {}),
            ...(whatsapp ? { whatsapp } : {}),
            source: 'meta_lead_form',
          }
        : undefined,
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
    note: row.notes[0] ?? null,
    external: {
      metaLeadId: lead.id,
      occurredAt: at && Date.parse(at) <= now.getTime() ? new Date(at) : now,
      customFields: {
        ...row.customFields,
        // A note holds 2000 characters; keep a longer answer whole as well.
        ...(row.notes.length > 1 ? { [mapping.notes as string]: row.notes.join('') } : {}),
      },
    },
  };
}
