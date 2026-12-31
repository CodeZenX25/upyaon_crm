/** What the answers of a Meta form mean for a lead. Pure. Used by the import and by the backfill. */
import {
  LEAD_ANSWER_FIELDS,
  cleanMetaText,
  normalizeTimeline,
  parseBudgetAnswer,
  parseFlatSizeAnswer,
  parseLocationAnswer,
} from '@re-crm/shared';
import type {
  LeadAnswerField,
  LeadExtraAnswer,
  LeadTimeline,
  MetaFormMapping,
} from '@re-crm/shared';

export interface RawAnswer {
  key: string;
  value: string;
}

export interface AnswerFields {
  timeline: LeadTimeline | null;
  budgetMin: number | null;
  budgetMax: number | null;
  locationPreference: string | null;
  flatSize: number | null;
}

const MAX_KEY = 500;

export const toExtraAnswer = (
  a: RawAnswer,
  field: LeadAnswerField | null = null,
): LeadExtraAnswer => ({
  key: a.key.slice(0, MAX_KEY),
  rawValue: a.value,
  label: cleanMetaText(a.key.slice(0, MAX_KEY)),
  value: cleanMetaText(a.value),
  field,
});

/** Read one answer into `out`. Returns the field it filled, or null when it could not be read. */
function read(field: LeadAnswerField, raw: string, out: AnswerFields): LeadAnswerField | null {
  if (field === 'timeline') out.timeline = normalizeTimeline(raw);
  else if (field === 'flatSize') out.flatSize = parseFlatSizeAnswer(raw);
  else if (field === 'locationPreference') out.locationPreference = parseLocationAnswer(raw);
  else return readBudget(field, raw, out);
  return out[field] === null ? null : field;
}

function readBudget(
  field: 'budgetMin' | 'budgetMax',
  raw: string,
  out: AnswerFields,
): LeadAnswerField | null {
  const budget = parseBudgetAnswer(raw);
  if (!budget) return null;
  // The answer to "minimum budget?" is a minimum, also when it is a plain number.
  const next =
    field === 'budgetMin'
      ? { min: budget.min ?? budget.max, max: out.budgetMax }
      : { min: budget.min ?? out.budgetMin, max: budget.max ?? out.budgetMax };
  if (next.min !== null && next.max !== null && next.min > next.max) return null;
  out.budgetMin = next.min;
  out.budgetMax = next.max;
  return field === 'budgetMin' || budget.max === null ? 'budgetMin' : 'budgetMax';
}

/**
 * Fill the fields that need interpretation. `answers` lists every question that was mapped to one
 * of them, with the person's own words; `rest` are the questions that were not.
 */
export function interpretAnswers(
  all: readonly RawAnswer[],
  mapping: MetaFormMapping,
): { fields: AnswerFields; answers: LeadExtraAnswer[]; rest: RawAnswer[] } {
  const fieldOf = new Map(
    LEAD_ANSWER_FIELDS.flatMap((f) => {
      const key = mapping[f];
      return key ? [[key.toLowerCase(), f] as const] : [];
    }),
  );
  const fields: AnswerFields = {
    timeline: null,
    budgetMin: null,
    budgetMax: null,
    locationPreference: null,
    flatSize: null,
  };
  const answers: LeadExtraAnswer[] = [];
  const rest: RawAnswer[] = [];
  for (const a of all) {
    const field = fieldOf.get(a.key.toLowerCase());
    if (field) answers.push(toExtraAnswer(a, read(field, a.value, fields)));
    else rest.push(a);
  }
  return { fields, answers, rest };
}
