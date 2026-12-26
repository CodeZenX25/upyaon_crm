import { z } from 'zod';
import { EmailSchema, ObjectIdSchema } from './auth';
import { CsvParseError, parseCsv, toCsv } from './csv';
import { LeadSourceSchema } from './enums';
import {
  ConsentInputSchema,
  LEAD_PURPOSES,
  LEAD_TIMELINES,
  PAYMENT_MODES,
  type LeadPurpose,
  type LeadTimeline,
  type NormalizedPhone,
  type PaymentMode,
} from './lead';
import { normalizePhone } from './phone';

/** Lead fields a CSV column can be mapped to. `name` and `phone` are required. */
export const LEAD_IMPORT_FIELDS = [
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
] as const;
export type LeadImportField = (typeof LEAD_IMPORT_FIELDS)[number];
export const LEAD_IMPORT_REQUIRED: readonly LeadImportField[] = ['name', 'phone'];

/** target field -> the CSV header that feeds it. */
export const LeadImportMappingSchema = z
  .partialRecord(z.enum(LEAD_IMPORT_FIELDS), z.string().trim().min(1).max(200))
  .refine((m) => LEAD_IMPORT_REQUIRED.every((f) => typeof m[f] === 'string'), {
    message: 'name and phone must be mapped',
  });
export type LeadImportMapping = Partial<Record<LeadImportField, string>>;

export const LEAD_IMPORT_MAX_REPORTED_ERRORS = 2000;
export const LEAD_IMPORT_DUPLICATE_MODES = ['merge', 'skip'] as const;

/** The body of POST /api/lead-imports (JSON, so the CSV text travels as a string). */
export const LeadImportBodySchema = z.object({
  csv: z.string().min(1),
  fileName: z.string().trim().min(1).max(200).default('leads.csv'),
  mapping: LeadImportMappingSchema,
  source: LeadSourceSchema.default('import'),
  /** true = validate and report only; nothing is written. */
  dryRun: z.boolean().default(false),
  /** What to do with a row whose phone already belongs to a lead (in the DB or earlier in the file). */
  duplicates: z.enum(LEAD_IMPORT_DUPLICATE_MODES).default('merge'),
  /** Consent is NOT assumed: unless the importer states it, the leads have none recorded. */
  consent: ConsentInputSchema.optional(),
  autoAssign: z.boolean().default(true),
  ownerId: ObjectIdSchema.optional(),
  projectId: ObjectIdSchema.optional(),
});
export type LeadImportBody = z.output<typeof LeadImportBodySchema>;
export type LeadImportInput = z.input<typeof LeadImportBodySchema>;

export const LEAD_IMPORT_ERROR_CODES = [
  'REQUIRED',
  'INVALID_PHONE',
  'INVALID_EMAIL',
  'INVALID_NUMBER',
  'INVALID_VALUE',
  'TOO_LONG',
  'BUDGET_ORDER',
  'TOO_MANY',
] as const;
export type LeadImportErrorCode = (typeof LEAD_IMPORT_ERROR_CODES)[number];

export interface LeadImportRowError {
  /** 1-based row number in the file, header = row 1 (so the first data row is 2). */
  row: number;
  column: LeadImportField;
  code: LeadImportErrorCode;
  /** The offending cell, cut to 100 chars so a report cannot be used to smuggle megabytes. */
  value: string;
}

export interface ParsedLeadRow {
  row: number;
  name: string;
  phones: NormalizedPhone[];
  emails: string[];
  sourceDetail: string | null;
  budgetMin: number | null;
  budgetMax: number | null;
  locationPreference: string | null;
  flatSize: number | null;
  purpose: LeadPurpose | null;
  timeline: LeadTimeline | null;
  paymentMode: PaymentMode | null;
  tags: string[];
  /** Row number of the first row in this file with the same phone, or null if this is the first. */
  duplicateOfRow: number | null;
}

export type LeadCsvFatal =
  | { reason: 'EMPTY_FILE' | 'MALFORMED_CSV' | 'TOO_MANY_ROWS' | 'NO_ROWS' }
  | { reason: 'COLUMN_NOT_FOUND' | 'DUPLICATE_COLUMNS'; columns: string[] };

export interface LeadCsvResult {
  fatal: LeadCsvFatal | null;
  totalRows: number;
  rows: ParsedLeadRow[];
  errors: LeadImportRowError[];
  errorsTruncated: boolean;
  /** Rows with at least one error (exact even when `errors` is capped). */
  invalidRows: number;
  /** Valid rows whose phone already appeared earlier in the file. */
  duplicateRowsInFile: number;
  headers: string[];
}

export interface LeadCsvContext {
  mapping: LeadImportMapping;
  maxRows: number;
}

const fatal = (f: LeadCsvFatal, headers: string[] = [], totalRows = 0): LeadCsvResult => ({
  fatal: f,
  totalRows,
  rows: [],
  errors: [],
  errorsTruncated: false,
  invalidRows: 0,
  duplicateRowsInFile: 0,
  headers,
});

/** Strip control characters (they have no business in a name or a note) and collapse the edges. */
const clean = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

function parseMoney(raw: string): number | null {
  const s = raw.replace(/[,\s৳]|tk\.?|bdt/gi, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return Number.isSafeInteger(n) && n <= 1_000_000_000_000 ? n : null;
}

function parseEnum<T extends string>(raw: string, values: readonly T[]): T | null {
  const v = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return (values as readonly string[]).includes(v) ? (v as T) : null;
}

/** Pure validation of a lead CSV against a column mapping. Never throws. */
export function validateLeadCsv(text: string, ctx: LeadCsvContext): LeadCsvResult {
  if (text.replace(/\uFEFF/g, '').trim() === '') return fatal({ reason: 'EMPTY_FILE' });
  let table: string[][];
  try {
    table = parseCsv(text);
  } catch (err) {
    if (err instanceof CsvParseError) return fatal({ reason: 'MALFORMED_CSV' });
    throw err;
  }
  const [headerRow, ...body] = table;
  if (!headerRow) return fatal({ reason: 'EMPTY_FILE' });
  const headers = headerRow.map((h) => h.trim());
  if (body.length === 0) return fatal({ reason: 'NO_ROWS' }, headers);
  if (body.length > ctx.maxRows) return fatal({ reason: 'TOO_MANY_ROWS' }, headers, body.length);

  const lower = headers.map((h) => h.toLowerCase());
  const index = new Map<LeadImportField, number>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const field of LEAD_IMPORT_FIELDS) {
    const wanted = ctx.mapping[field];
    if (!wanted) continue;
    const w = wanted.trim().toLowerCase();
    const hits = lower.flatMap((h, i) => (h === w ? [i] : []));
    if (hits.length === 0) missing.push(wanted);
    else if (hits.length > 1) ambiguous.push(wanted);
    else index.set(field, hits[0] as number);
  }
  for (const f of LEAD_IMPORT_REQUIRED)
    if (!ctx.mapping[f] && !missing.includes(f)) missing.push(f);
  if (missing.length > 0) return fatal({ reason: 'COLUMN_NOT_FOUND', columns: missing }, headers);
  if (ambiguous.length > 0)
    return fatal({ reason: 'DUPLICATE_COLUMNS', columns: ambiguous }, headers);

  const rows: ParsedLeadRow[] = [];
  const errors: LeadImportRowError[] = [];
  let errorsTruncated = false;
  let invalidRows = 0;
  let duplicateRowsInFile = 0;
  const firstRowByPhone = new Map<string, number>();

  body.forEach((cells, i) => {
    const row = i + 2;
    const rowErrors: LeadImportRowError[] = [];
    const cell = (f: LeadImportField): string => {
      const idx = index.get(f);
      return idx === undefined ? '' : clean(cells[idx] ?? '');
    };
    const fail = (column: LeadImportField, code: LeadImportErrorCode, value: string) =>
      rowErrors.push({ row, column, code, value: value.slice(0, 100) });

    const name = cell('name');
    if (!name) fail('name', 'REQUIRED', '');
    else if (name.length > 120) fail('name', 'TOO_LONG', name);

    const phones: NormalizedPhone[] = [];
    for (const f of ['phone', 'phone2'] as const) {
      const raw = cell(f);
      if (!raw) {
        if (f === 'phone') fail('phone', 'REQUIRED', '');
        continue;
      }
      const r = normalizePhone(raw);
      if (!r.valid) fail(f, 'INVALID_PHONE', raw);
      else if (!phones.some((p) => p.e164 === r.e164))
        phones.push({ e164: r.e164, primary: phones.length === 0, suspicious: r.suspicious });
    }

    const emails: string[] = [];
    const emailRaw = cell('email');
    if (emailRaw) {
      for (const part of emailRaw
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean)) {
        const e = EmailSchema.safeParse(part);
        if (e.success) {
          if (!emails.includes(e.data)) emails.push(e.data);
        } else fail('email', 'INVALID_EMAIL', part);
      }
      if (emails.length > 5) fail('email', 'TOO_MANY', emailRaw);
    }

    const text = (f: 'sourceDetail' | 'locationPreference', max: number): string | null => {
      const v = cell(f);
      if (!v) return null;
      if (v.length > max) {
        fail(f, 'TOO_LONG', v);
        return null;
      }
      return v;
    };
    const sourceDetail = text('sourceDetail', 200);
    const locationPreference = text('locationPreference', 200);

    const money = (f: 'budgetMin' | 'budgetMax'): number | null => {
      const v = cell(f);
      if (!v) return null;
      const n = parseMoney(v);
      if (n === null) fail(f, 'INVALID_NUMBER', v);
      return n;
    };
    const budgetMin = money('budgetMin');
    const budgetMax = money('budgetMax');
    if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax)
      fail('budgetMax', 'BUDGET_ORDER', cell('budgetMax'));

    let flatSize: number | null = null;
    const flatRaw = cell('flatSize');
    if (flatRaw) {
      const n = parseMoney(flatRaw);
      if (n === null || n < 50 || n > 100_000) fail('flatSize', 'INVALID_NUMBER', flatRaw);
      else flatSize = n;
    }

    const choice = <T extends string>(f: LeadImportField, values: readonly T[]): T | null => {
      const v = cell(f);
      if (!v) return null;
      const parsed = parseEnum(v, values);
      if (parsed === null) fail(f, 'INVALID_VALUE', v);
      return parsed;
    };
    const purpose = choice('purpose', LEAD_PURPOSES);
    const timeline = choice('timeline', LEAD_TIMELINES);
    const paymentMode = choice('paymentMode', PAYMENT_MODES);

    const tags: string[] = [];
    const tagsRaw = cell('tags');
    if (tagsRaw) {
      for (const t of tagsRaw
        .split(';')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)) {
        if (t.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{N}_ -]*$/u.test(t))
          fail('tags', 'INVALID_VALUE', t);
        else if (!tags.includes(t)) tags.push(t);
      }
      if (tags.length > 10) fail('tags', 'TOO_MANY', tagsRaw);
    }

    if (rowErrors.length > 0) {
      invalidRows += 1;
      for (const e of rowErrors) {
        if (errors.length < LEAD_IMPORT_MAX_REPORTED_ERRORS) errors.push(e);
        else errorsTruncated = true;
      }
      return;
    }

    let duplicateOfRow: number | null = null;
    for (const p of phones) {
      const seen = firstRowByPhone.get(p.e164);
      if (seen !== undefined) {
        duplicateOfRow = seen;
        break;
      }
    }
    if (duplicateOfRow === null) for (const p of phones) firstRowByPhone.set(p.e164, row);
    else duplicateRowsInFile += 1;

    rows.push({
      row,
      name,
      phones,
      emails,
      sourceDetail,
      budgetMin,
      budgetMax,
      locationPreference,
      flatSize,
      purpose,
      timeline,
      paymentMode,
      tags,
      duplicateOfRow,
    });
  });

  return {
    fatal: null,
    totalRows: body.length,
    rows,
    errors,
    errorsTruncated,
    invalidRows,
    duplicateRowsInFile,
    headers,
  };
}

/** The error report people download. Cells that look like formulas are neutralised by `toCsv`. */
export function leadImportErrorsToCsv(errors: readonly LeadImportRowError[]): string {
  return toCsv([
    ['row', 'column', 'code', 'value'],
    ...errors.map((e) => [e.row, e.column, e.code, e.value]),
  ]);
}

export const LEAD_CSV_TEMPLATE = toCsv([
  ['name', 'phone', 'email', 'budgetMax', 'locationPreference', 'tags'],
  ['Rahim Uddin', '01712845679', 'rahim@example.com', 9000000, 'Bashundhara', 'vip;referral'],
  ['Karima Akter', '01812845672', '', '', 'Uttara', ''],
]);

const SYNONYMS: Record<LeadImportField, readonly string[]> = {
  name: ['name', 'full name', 'fullname', 'customer', 'customer name', 'lead name', 'নাম'],
  phone: [
    'phone',
    'mobile',
    'phone number',
    'mobile number',
    'cell',
    'contact',
    'whatsapp',
    'ফোন',
    'মোবাইল',
  ],
  phone2: ['phone2', 'phone 2', 'alternate phone', 'alt phone', 'secondary phone', 'mobile 2'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  sourceDetail: ['source detail', 'sourcedetail', 'referrer', 'referred by'],
  budgetMin: ['budget min', 'budgetmin', 'min budget', 'minimum budget'],
  budgetMax: ['budget', 'budget max', 'budgetmax', 'max budget', 'maximum budget'],
  locationPreference: ['location', 'preferred location', 'area', 'location preference'],
  flatSize: ['flat size', 'size', 'sqft', 'size sqft', 'flatsize'],
  purpose: ['purpose'],
  timeline: ['timeline', 'when'],
  paymentMode: ['payment', 'payment mode', 'paymentmode'],
  tags: ['tags', 'tag', 'labels'],
};

/** Best-effort first guess so the wizard starts with a sensible mapping. Never throws. */
export function guessLeadMapping(headers: readonly string[]): LeadImportMapping {
  const out: LeadImportMapping = {};
  const used = new Set<number>();
  for (const field of LEAD_IMPORT_FIELDS) {
    const idx = headers.findIndex(
      (h, i) => !used.has(i) && SYNONYMS[field].includes(h.trim().toLowerCase()),
    );
    if (idx >= 0) {
      used.add(idx);
      out[field] = (headers[idx] as string).trim();
    }
  }
  return out;
}

// ---- import results ----------------------------------------------------------------------------
export const LeadImportSummarySchema = z.object({
  /** Not set for a dry run: nothing was stored. */
  batchId: z.string().nullable(),
  dryRun: z.boolean(),
  fileName: z.string(),
  totalRows: z.number(),
  /** Rows that would be / were new leads. */
  created: z.number(),
  /** Rows merged into an existing lead (in the database or earlier in the file). */
  merged: z.number(),
  /** Duplicate rows left alone because duplicates = skip. */
  skipped: z.number(),
  invalid: z.number(),
  /** Rows that were valid but could not be saved (should be 0). */
  failed: z.number(),
  errors: z.array(
    z.object({
      row: z.number(),
      column: z.enum(LEAD_IMPORT_FIELDS),
      code: z.enum(LEAD_IMPORT_ERROR_CODES),
      value: z.string(),
    }),
  ),
  errorsTruncated: z.boolean(),
  status: z.enum(['dry_run', 'running', 'completed', 'failed']),
  createdAt: z.string().nullable(),
});
export type LeadImportSummary = z.infer<typeof LeadImportSummarySchema>;
