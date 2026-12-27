/**
 * What a spreadsheet's columns mean: header aliases (English and Bangla), header-row detection, the
 * Meta Lead Ads export preset and the mapping guess. Pure functions shared by the API and the web.
 */
import { detectDelimiter, parseCsv } from './csv';
import type { LeadStage } from './enums';

/** Columns that only exist in a Meta export; they end up on the lead's attribution record. */
export const LEAD_IMPORT_META_FIELDS = [
  'metaLeadId',
  'campaignId',
  'campaignName',
  'adsetId',
  'adsetName',
  'adId',
  'adName',
  'formId',
  'formName',
  'platform',
  'isOrganic',
] as const;

export const LEAD_IMPORT_BASE_FIELDS = [
  'name',
  'phone',
  'phone2',
  'email',
  'sourceDetail',
  'budgetMin',
  'budgetMax',
  'locationPreference',
  'flatSize',
  'purpose',
  'timeline',
  'paymentMode',
  'tags',
  'notes',
  'status',
  'createdTime',
] as const;

/** Every lead field a column can be mapped to. `name` and `phone` are required. */
export const LEAD_IMPORT_FIELDS = [...LEAD_IMPORT_BASE_FIELDS, ...LEAD_IMPORT_META_FIELDS] as const;
export type LeadImportField = (typeof LEAD_IMPORT_FIELDS)[number];
export const LEAD_IMPORT_REQUIRED: readonly LeadImportField[] = ['name', 'phone'];
export type LeadImportMapping = Partial<Record<LeadImportField, string>>;

/** Lower case, punctuation and symbols removed, so "Full_Name:" and "full name" are the same. */
export function normalizeHeader(header: string): string {
  return header
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** Accepted header names per field, best first. */
const ALIASES: Record<LeadImportField, readonly string[]> = {
  name: [
    'full name',
    'name',
    'fullname',
    'customer name',
    'lead name',
    'client name',
    'customer',
    'নাম',
    'পুরো নাম',
    'গ্রাহকের নাম',
  ],
  phone: [
    'phone number',
    'phone',
    'mobile number',
    'mobile',
    'মোবাইল নম্বর',
    'মোবাইল নাম্বার',
    'ফোন নম্বর',
    'ফোন নাম্বার',
    'ফোন',
    'মোবাইল',
    'contact number',
    'contact no',
    'mobile no',
    'phone no',
    'cell no',
    'number',
    'contact',
    'cell',
    'whatsapp number',
    'whatsapp',
  ],
  phone2: [
    'phone2',
    'phone 2',
    'second phone',
    'alternate phone',
    'alt phone',
    'secondary phone',
    'mobile 2',
    'whatsapp number',
    'whatsapp',
    'বিকল্প নম্বর',
  ],
  email: ['email', 'e mail', 'email address', 'mail', 'ইমেইল', 'ই মেইল'],
  sourceDetail: ['source detail', 'sourcedetail', 'referrer', 'referred by'],
  budgetMin: ['budget min', 'budgetmin', 'min budget', 'minimum budget'],
  budgetMax: ['budget', 'budget max', 'budgetmax', 'max budget', 'maximum budget', 'বাজেট'],
  locationPreference: ['location', 'preferred location', 'location preference', 'area', 'এলাকা'],
  flatSize: ['flat size', 'flatsize', 'size', 'sqft', 'size sqft', 'ফ্ল্যাট সাইজ'],
  purpose: ['purpose'],
  timeline: ['timeline', 'when'],
  paymentMode: ['payment', 'payment mode', 'paymentmode'],
  tags: ['tags', 'tag', 'labels'],
  notes: [
    'notes',
    'note',
    'call note',
    'call notes',
    'conversation',
    'conversation note',
    'comments',
    'comment',
    'remarks',
    'কথোপকথন নোট',
    'কথোপকথন',
    'নোট',
    'মন্তব্য',
  ],
  status: ['status', 'lead status', 'call status', 'স্ট্যাটাস', 'অবস্থা'],
  createdTime: ['created time', 'created date', 'created at', 'date', 'তারিখ'],
  metaLeadId: ['id', 'leads center id', 'lead id', 'leadgen id'],
  campaignId: ['campaign id'],
  campaignName: ['campaign name'],
  adsetId: ['adset id', 'ad set id'],
  adsetName: ['adset name', 'ad set name'],
  adId: ['ad id'],
  adName: ['ad name'],
  formId: ['form id'],
  formName: ['form name'],
  platform: ['platform'],
  isOrganic: ['is organic'],
};

const ALIAS_SET = new Set(Object.values(ALIASES).flat().map(normalizeHeader));
const IDENTITY = new Set([...ALIASES.name, ...ALIASES.phone].map(normalizeHeader));

const META_COLUMNS = ['created time', 'ad id', 'adset id', 'campaign id', 'form id'];

/** A Meta Lead Ads export: it has the lead id and all the ad hierarchy columns. */
export function isMetaExport(headers: readonly string[]): boolean {
  const have = new Set(headers.map(normalizeHeader));
  return META_COLUMNS.every((c) => have.has(c)) && ALIASES.metaLeadId.some((a) => have.has(a));
}

export const HEADER_SCAN_ROWS = 10;

/**
 * The 1-based row that holds the column names, or null. Looks at the first rows that are not blank
 * and takes the one with the most known column names; it must have at least two, one of them a name
 * or a phone column, so a title row or a data row is never picked.
 */
export function detectHeaderRow(rows: ReadonlyArray<readonly string[]>): number | null {
  let best: { row: number; score: number } | null = null;
  let seen = 0;
  for (let i = 0; i < rows.length && seen < HEADER_SCAN_ROWS; i++) {
    const cells = (rows[i] as readonly string[]).map(normalizeHeader).filter(Boolean);
    if (cells.length === 0) continue;
    seen++;
    const score = cells.filter((c) => ALIAS_SET.has(c)).length;
    if (score < 2 || !cells.some((c) => IDENTITY.has(c))) continue;
    if (!best || score > best.score) best = { row: i + 1, score };
  }
  return best?.row ?? null;
}

/** All rows of a spreadsheet, blank ones included, so index + 1 is the row number. */
export function readLeadTable(text: string): string[][] {
  const rows = parseCsv(text, { delimiter: detectDelimiter(text), keepBlank: true });
  while (rows.length > 0 && isBlankRow(rows[rows.length - 1] as string[])) rows.pop();
  return rows;
}

export const isBlankRow = (cells: readonly string[]): boolean => cells.every((c) => !c.trim());

/** Best-effort first mapping. Meta-only columns are mapped only for a Meta export. */
export function guessLeadMapping(headers: readonly string[]): LeadImportMapping {
  const normalized = headers.map(normalizeHeader);
  const meta = isMetaExport(headers);
  const fields: readonly LeadImportField[] = meta ? LEAD_IMPORT_FIELDS : LEAD_IMPORT_BASE_FIELDS;
  const used = new Set<number>();
  const out: LeadImportMapping = {};
  for (const field of fields) {
    for (const alias of ALIASES[field]) {
      const want = normalizeHeader(alias);
      const i = normalized.findIndex((h, at) => h === want && !used.has(at));
      if (i < 0) continue;
      used.add(i);
      out[field] = (headers[i] as string).trim();
      break;
    }
  }
  return out;
}

/** The same columns in any order give the same signature: the key of a saved mapping. */
export function headerSignature(headers: readonly string[]): string {
  return headers.map(normalizeHeader).filter(Boolean).sort().join('|');
}

/** Pre-filled choices of the status table. Anything not listed stays unmapped. */
const STATUS_SUGGESTIONS: ReadonlyArray<[LeadStage, readonly string[]]> = [
  ['new', ['new', 'created', 'complete', 'নতুন']],
  ['contacted', ['contacted', 'follow up', 'followup', 'ফলোআপ', 'কথা হয়েছে']],
  ['qualified', ['qualified', 'interested', 'আগ্রহী']],
  [
    'site_visit_scheduled',
    ['site visit', 'site visit scheduled', 'সাইট ভিজিট', 'সাইট দেখতে চায়', 'সাইট ভিজিট করতে চায়'],
  ],
  ['site_visit_done', ['site visit done', 'visited']],
  ['negotiation', ['negotiation']],
  ['booking', ['booking', 'booked', 'বুকিং']],
  ['sold', ['sold']],
];

export const normalizeStatus = normalizeHeader;

export function suggestStage(value: string): LeadStage | null {
  const v = normalizeStatus(value);
  const hit = STATUS_SUGGESTIONS.find(([, names]) => names.some((n) => normalizeStatus(n) === v));
  return hit?.[0] ?? null;
}

/** The tag that keeps an unmapped status visible on the lead. null if nothing usable is left. */
export function statusTag(value: string): string | null {
  const tag = value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .slice(0, 30)
    .trim();
  return tag || null;
}
