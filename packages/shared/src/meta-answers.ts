/**
 * Reading the answers of a Meta lead form. Meta sends questions and multiple-choice answers as keys
 * ("৩_মাসের_মধ্যে"), in English or Bangla. Pure functions: whatever cannot be read for certain gives
 * null, and the caller keeps the person's own words.
 */
import type { LeadAnswerField, LeadTimeline } from './lead';
import { normalizeHeader } from './lead-import-columns';

/** Bangla letters such as য় have two encodings; patterns and input both use NFC. */
const rx = (source: string, flags = 'u') => new RegExp(source.normalize('NFC'), flags);

/** Underscores become spaces. E-mail and web addresses keep theirs. Safe to apply twice. */
export function cleanMetaText(raw: string): string {
  return raw
    .split(/(\s+)/)
    .map((part) => (/@|:\/\/|^www\./i.test(part) ? part : part.replace(/_+/g, ' ')))
    .join('')
    .replace(/[^\S\r\n]+/g, ' ')
    .trim();
}

/** One spelling to match against: NFC, lower case, 0-9 digits, "-" for every dash. */
const plain = (raw: string): string =>
  raw
    .normalize('NFC')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .toLowerCase()
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/[‐-―]/g, '-')
    .replace(/[_\s]+/g, ' ')
    .replace(/[\s?!.।]+$/, '')
    .trim();

// ---- timeline ----------------------------------------------------------------------------------
const NUMBER_WORDS = new Map(
  Object.entries({
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    twelve: 12,
    এক: 1,
    দুই: 2,
    তিন: 3,
    চার: 4,
    পাঁচ: 5,
    ছয়: 6,
    বারো: 12,
  }).map(([word, n]) => [word.normalize('NFC'), String(n)]),
);
const UNDECIDED = rx(
  'জানি না|নিশ্চিত ন|সিদ্ধান্ত নিইনি|সিদ্ধান্ত নেইনি|শুধু দেখছি|not sure|undecided|not decided|don.?t know|just (?:looking|browsing)|^unknown$',
);
const NEGATED = rx('(?:^| )(?:না|নয়|নেই|not|no|never|don.?t)(?: |$)');
const NO_MORE_THAN = /\b(?:not|no) more than\b/g;
const AFTER = rx('\\+|\\b(?:after|more than|over|beyond|later)\\b|পরে|পর(?: |$)|বেশি|অধিক');
const NOW = rx(
  'এখনই|এখনি|এক্ষুনি|অবিলম্বে|এই মুহূর্তে|যত দ্রুত|যত তাড়াতাড়ি|\\b(?:immediate|immediately|asap|as soon as possible|right now|now)\\b',
);
const LATER = rx('^(?:later|in (?:the )?future|পরে|ভবিষ্যতে)$');
const PERIOD = rx(
  '(\\d+)(?: ?(?:-|to|থেকে) ?(\\d+))? ?\\+? ?(day|week|month|year|দিন|সপ্তাহ|মাস|বছর)',
  'gu',
);
const MONTHS_PER: Record<string, number> = {
  day: 1 / 30,
  দিন: 1 / 30,
  week: 7 / 30,
  সপ্তাহ: 7 / 30,
  month: 1,
  মাস: 1,
  year: 12,
  বছর: 12,
};

/** "৩ মাসের মধ্যে", "within 3 months", "3-6 months", "এখনই" -> the CRM's timeline, or null. */
export function normalizeTimeline(raw: string): LeadTimeline | null {
  const s = plain(raw)
    .split(' ')
    .map((w) => NUMBER_WORDS.get(w) ?? w)
    .join(' ')
    .replace(NO_MORE_THAN, 'within');
  if (!s) return null;
  if (UNDECIDED.test(s)) return 'unknown';
  if (NEGATED.test(s)) return null;

  const periods = [...s.matchAll(PERIOD)];
  if (periods.length > 0) {
    // "3 months to 6 months" is a range; "1 year 6 months" is a sum we do not guess at.
    if (periods.length > 1 && !rx('-| to |থেকে').test(s)) return null;
    const months = Math.max(
      ...periods.map((m) => Number(m[2] ?? m[1]) * (MONTHS_PER[m[3] as string] as number)),
    );
    if (AFTER.test(s)) return months >= 3 ? 'later' : null;
    if (months <= 0) return null;
    if (months <= 3) return 'within_3_months';
    if (months <= 6) return 'within_6_months';
    return months <= 12 ? 'within_12_months' : 'later';
  }
  if (NOW.test(s)) return 'immediate';
  return LATER.test(s) ? 'later' : null;
}

// ---- budget and flat size ----------------------------------------------------------------------
const UNITS: ReadonlyArray<[RegExp, number]> = [
  [rx('^(?:crores?|cr|কোটি)$'), 10_000_000],
  [rx('^(?:lakhs?|lacs?|লাখ|লক্ষ)$'), 100_000],
];
const AMOUNT = rx(
  '^(\\d+(?:\\.\\d+)?)(?: ?(crores?|cr|কোটি|lakhs?|lacs?|লাখ|লক্ষ)(?:র|ের)?)?(?: (\\d+(?:\\.\\d+)?) ?(lakhs?|lacs?|লাখ|লক্ষ)(?:র|ের)?)?$',
);
const unitOf = (word: string | undefined) => UNITS.find(([re]) => word && re.test(word))?.[1];
/** A smaller figure is a typo or lacks its unit ("50" for 50 lakh): not a price of a flat. */
const MIN_BUDGET = 100_000;
const MAX_BUDGET = 1_000_000_000_000;

function parseAmount(text: string, inherited?: number): { value: number; unit?: number } | null {
  const m = AMOUNT.exec(text.trim());
  if (!m) return null;
  const unit = unitOf(m[2]);
  if (m[3] && unit !== 10_000_000) return null;
  const value = Math.round(
    Number(m[1]) * (unit ?? inherited ?? 1) + (m[3] ? Number(m[3]) * 100_000 : 0),
  );
  return { value, ...(unit ? { unit } : {}) };
}

const AT_MOST = rx(
  '^(?:under|below|up ?to|within|less than|max(?:imum)?|সর্বোচ্চ) | ?(?:পর্যন্ত|(?:এর )?(?:মধ্যে|নিচে|কম)|or less)$',
);
const AT_LEAST = rx(
  '^(?:over|above|more than|min(?:imum)?|সর্বনিম্ন) | ?(?:\\+|(?:এর )?(?:বেশি|উপরে|ওপরে)|or more|and above|or above)$',
);

/** "৫০-৬০ লাখ", "1 crore 20 lakh", "under 80 lakh", "9000000" -> BDT, or null if unsure. */
export function parseBudgetAnswer(raw: string): { min: number | null; max: number | null } | null {
  let s = plain(raw)
    .replace(/,(?=\d)/g, '')
    .replace(rx('৳|টাকার|টাকা|\\b(?:bdt|taka|tk)\\b\\.?', 'gu'), ' ')
    .replace(/ +/g, ' ')
    .trim();
  const most = AT_MOST.test(s);
  const least = AT_LEAST.test(s);
  if (most && least) return null;
  s = s.replace(most ? AT_MOST : AT_LEAST, '').trim();

  const parts = s.split(rx(' ?(?:-| to |থেকে) ?'));
  if (parts.length > 2 || (parts.length === 2 && least)) return null;
  const last = parseAmount(parts[parts.length - 1] as string);
  if (!last) return null;
  const first = parts.length === 2 ? parseAmount(parts[0] as string, last.unit) : null;
  if (parts.length === 2 && !first) return null;
  const min = first?.value ?? (least ? last.value : null);
  const max = least ? null : last.value;
  if ([min, max].some((n) => n !== null && (n < MIN_BUDGET || n > MAX_BUDGET))) return null;
  return min !== null && max !== null && min > max ? null : { min, max };
}

const FLAT_SIZE = rx(
  '^(\\d+(?:\\.\\d+)?) ?(?:sq ?ft|sft|sq\\.? ?(?:ft|feet|foot)|square ?(?:ft|feet|foot)|স্কয়ার ?(?:ফিট|ফুট)?|স্কোয়ার ?(?:ফিট|ফুট)?|বর্গ ?ফুট)?$',
);

/** One size in square feet. A range has no single value, so it stays an answer. */
export function parseFlatSizeAnswer(raw: string): number | null {
  const m = FLAT_SIZE.exec(plain(raw).replace(/,(?=\d)/g, ''));
  const n = m ? Math.round(Number(m[1])) : 0;
  return n >= 50 && n <= 100_000 ? n : null;
}

const YES_NO = rx('^(?:yes|no|হ্যাঁ|হ্যা|না|জি|জ্বি)$');

/** A place in the person's words. "Yes" is an answer to some other kind of question. */
export function parseLocationAnswer(raw: string): string | null {
  const text = cleanMetaText(raw);
  return text && text.length <= 200 && !YES_NO.test(plain(raw)) ? text : null;
}

// ---- questions ---------------------------------------------------------------------------------
const QUESTIONS: ReadonlyArray<{ field: LeadAnswerField; all: RegExp[]; not?: RegExp }> = [
  {
    field: 'timeline',
    all: [
      rx('কবে|কখন|কত দিন|কতদিন|কত মাস|\\bwhen\\b|how soon|time ?(?:line|frame)'),
      rx('কিন|ক্রয়|নিতে|নেবেন|buy|purchas|invest|\\bbook|time ?(?:line|frame)'),
    ],
    not: rx('কল|ফোন|যোগাযোগ|ভিজিট|call|contact|visit'),
  },
  {
    field: 'budgetMax',
    all: [rx('বাজেট|\\bbudget')],
    not: rx('কিস্তি|মাসিক|ডাউন|instal|month|down ?payment'),
  },
  {
    field: 'flatSize',
    all: [rx('সাইজ|আয়তন|স্কয়ার|স্কোয়ার|বর্গ ?ফুট|\\b(?:size|sq ?ft|sft|square (?:feet|foot|ft))\\b')],
    not: rx('পরিবার|family'),
  },
  {
    field: 'locationPreference',
    all: [
      rx('এলাকা|লোকেশন|কোথায়|\\b(?:locations?|areas?|where)\\b'),
      rx('কোন|কোথায়|পছন্দ|\\b(?:which|where|what|prefer\\w*)\\b'),
    ],
    not: rx('বর্তমান|থাকেন|অফিস|\\b(?:current\\w*|live|living|office|work)\\b'),
  },
];

/** Which lead field a question asks for, or null. Wording varies per form, so this looks at words. */
export function classifyMetaQuestion(key: string): LeadAnswerField | null {
  const q = normalizeHeader(key);
  const hit = QUESTIONS.find((r) => r.all.every((re) => re.test(q)) && !r.not?.test(q));
  return hit?.field ?? null;
}
