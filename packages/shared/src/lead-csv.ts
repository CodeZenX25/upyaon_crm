import { z } from 'zod';
import { EmailSchema, ObjectIdSchema } from './auth';
import { CsvParseError, toCsv } from './csv';
import { LeadSourceSchema, LeadStageSchema } from './enums';
import type { LeadStage } from './enums';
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
import {
  LEAD_IMPORT_FIELDS,
  LEAD_IMPORT_REQUIRED,
  detectHeaderRow,
  isBlankRow,
  isMetaExport,
  normalizeStatus,
  readLeadTable,
  statusTag,
  type LeadImportField,
  type LeadImportMapping,
} from './lead-import-columns';
import { normalizePhone } from './phone';

const HeaderText = z.string().trim().min(1).max(500);

/** target field -> the CSV header that feeds it. */
export const LeadImportMappingSchema = z
  .partialRecord(z.enum(LEAD_IMPORT_FIELDS), HeaderText)
  .refine((m) => LEAD_IMPORT_REQUIRED.every((f) => typeof m[f] === 'string'), {
    message: 'name and phone must be mapped',
  });

export const LeadImportStatusMapSchema = z
  .array(z.object({ value: z.string().trim().min(1).max(200), stage: LeadStageSchema }))
  .max(100);
export type LeadImportStatusMap = z.infer<typeof LeadImportStatusMapSchema>;

export const LEAD_IMPORT_MAX_REPORTED_ERRORS = 2000;
export const LEAD_IMPORT_MAX_COLUMNS = 100;
export const LEAD_IMPORT_DUPLICATE_MODES = ['merge', 'skip'] as const;
export const LEAD_IMPORT_CONSENT_SOURCES = ['meta_lead_form', 'manual_import'] as const;

/** The body of POST /api/lead-imports (JSON, so the CSV text travels as a string). */
export const LeadImportBodySchema = z.object({
  csv: z.string().min(1),
  fileName: z.string().trim().min(1).max(200).default('leads.csv'),
  mapping: LeadImportMappingSchema,
  /** 1-based row of the column names. Left out = detect it. */
  headerRow: z.number().int().min(1).max(100).optional(),
  statusMap: LeadImportStatusMapSchema.default([]),
  source: LeadSourceSchema.default('import'),
  /** true = validate and report only; nothing is written. */
  dryRun: z.boolean().default(false),
  /** What to do with a row whose phone already belongs to a lead (in the DB or earlier in the file). */
  duplicates: z.enum(LEAD_IMPORT_DUPLICATE_MODES).default('merge'),
  /** Consent is NOT assumed: unless the importer confirms it, the leads have none recorded. */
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
  'INVALID_DATE',
  'TOO_LONG',
  'BUDGET_ORDER',
  'TOO_MANY',
  // why a good row was not imported
  'TEST_LEAD',
  'ALREADY_IMPORTED',
  'REPEATED_ROW',
  'DUPLICATE_SKIPPED',
] as const;
export type LeadImportErrorCode = (typeof LEAD_IMPORT_ERROR_CODES)[number];

/** error = the row is not imported; warning = imported, the value is kept as extra information. */
export const LEAD_IMPORT_SEVERITIES = ['error', 'warning', 'skipped'] as const;
export type LeadImportSeverity = (typeof LEAD_IMPORT_SEVERITIES)[number];

export interface LeadImportRowError {
  /** The row number a spreadsheet shows (header row and blank rows count). */
  row: number;
  column: LeadImportField | 'row';
  code: LeadImportErrorCode;
  /** The offending cell, cut to 100 chars so a report cannot be used to smuggle megabytes. */
  value: string;
  severity: LeadImportSeverity;
}

export interface ImportTouch {
  campaignId?: string;
  campaignName?: string;
  adsetId?: string;
  adsetName?: string;
  adId?: string;
  adName?: string;
  formId?: string;
  formName?: string;
  platform?: string;
  isOrganic?: boolean;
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
  notes: string[];
  /** From the status table; null = start as New. */
  stage: LeadStage | null;
  /** ISO, UTC. */
  createdAt: string | null;
  metaLeadId: string | null;
  touch: ImportTouch;
  /** Every column that did not become a lead field, by header. Nothing is dropped. */
  customFields: Record<string, string>;
  /** The row's content in a stable form, to recognise it when the file is imported again. */
  fingerprint: string;
  /** A dummy row Meta's testing tool produced. */
  isTest: boolean;
}

export type LeadCsvFatal =
  | {
      reason:
        | 'EMPTY_FILE'
        | 'MALFORMED_CSV'
        | 'TOO_MANY_ROWS'
        | 'TOO_MANY_COLUMNS'
        | 'NO_ROWS'
        | 'NO_HEADER';
    }
  | { reason: 'COLUMN_NOT_FOUND' | 'DUPLICATE_COLUMNS'; columns: string[] };

export interface LeadCsvResult {
  fatal: LeadCsvFatal | null;
  totalRows: number;
  rows: ParsedLeadRow[];
  errors: LeadImportRowError[];
  errorsTruncated: boolean;
  /** Rows with at least one error (exact even when `errors` is capped). */
  invalidRows: number;
  invalidPhoneRows: number;
  /** Imported rows that had a value which could only be kept as extra information. */
  warningRows: number;
  headers: string[];
  headerRow: number | null;
  meta: boolean;
}

export interface LeadCsvContext {
  mapping: LeadImportMapping;
  maxRows: number;
  headerRow?: number;
  statusMap?: LeadImportStatusMap;
  now?: Date;
}

const fatal = (f: LeadCsvFatal, headers: string[] = [], totalRows = 0): LeadCsvResult => ({
  fatal: f,
  totalRows,
  rows: [],
  errors: [],
  errorsTruncated: false,
  invalidRows: 0,
  invalidPhoneRows: 0,
  warningRows: 0,
  headers,
  headerRow: null,
  meta: false,
});

/** Strip control characters (they have no business in a name or a note) and trim the edges. */
const clean = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

const asciiDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));

function parseMoney(raw: string): number | null {
  const s = asciiDigits(raw).replace(/[,\s৳]|tk\.?|bdt/gi, '');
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

/** Times without an offset are read as Bangladesh time. */
const LOCAL_OFFSET = '+06:00';

/**
 * "2026-12-13T10:20:30-08:00" (Meta), "2026-12-13 10:20", "2026-12-13" or "13/12/2026" (day first)
 * -> ISO in UTC. null for anything else, or a date that does not exist.
 */
export function parseImportDate(raw: string): string | null {
  const s = asciiDigits(raw.trim());
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
      s,
    );
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:,?\s+(\d{1,2}):(\d{2}))?$/.exec(s);
  if (!iso && !dmy) return null;
  const [y, mo, d] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : [Number(dmy![3]), Number(dmy![2]), Number(dmy![1])];
  const m = (iso ?? dmy)!;
  const h = Number(m[4] ?? 0);
  const min = Number(m[5] ?? 0);
  const sec = iso ? Number(iso[6] ?? 0) : 0;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (y < 2000 || h > 23 || min > 59 || sec > 59) return null;
  const zone = (iso?.[7] ?? LOCAL_OFFSET).toUpperCase();
  const offset =
    zone === 'Z'
      ? 0
      : (zone.startsWith('-') ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
  return new Date(Date.UTC(y, mo - 1, d, h, min - offset, sec)).toISOString();
}

/** Meta writes ids as "l:123", "ag:123", "c:123": keep the number, so files and webhooks agree. */
const stripIdPrefix = (v: string) => v.replace(/^[a-z]{1,3}:/i, '').trim();

const NOTE_CHUNK = 2000;
const MAX_NOTES_LENGTH = 10_000;
const MAX_CUSTOM_LENGTH = 5000;

/** Header names made unique and safe to use as object (and MongoDB) keys. */
function customKeys(headers: readonly string[]): string[] {
  const seen = new Set<string>();
  return headers.map((h, i) => {
    let base = (h || `column ${i + 1}`).replace(/[.$\u0000]/g, '_').slice(0, 200); // eslint-disable-line no-control-regex
    if (['__proto__', 'constructor', 'prototype'].includes(base)) base = `${base}_`;
    let key = base;
    for (let n = 2; seen.has(key); n++) key = `${base} (${n})`;
    seen.add(key);
    return key;
  });
}

/** Pure validation of a lead spreadsheet against a column mapping. Never throws. */
export function validateLeadCsv(text: string, ctx: LeadCsvContext): LeadCsvResult {
  if (text.replace(/\uFEFF/g, '').trim() === '') return fatal({ reason: 'EMPTY_FILE' });
  let table: string[][];
  try {
    table = readLeadTable(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err instanceof CsvParseError) return fatal({ reason: 'MALFORMED_CSV' });
    throw err;
  }
  return validateLeadTable(table, ctx);
}

/** The same rules for rows that are already split into cells (e.g. the answers of a Meta form). */
export function validateLeadTable(table: string[][], ctx: LeadCsvContext): LeadCsvResult {
  if (table.length === 0) return fatal({ reason: 'EMPTY_FILE' });
  const headerRow = ctx.headerRow ?? detectHeaderRow(table);
  const head = headerRow === null ? undefined : table[headerRow - 1];
  if (headerRow === null || !head || isBlankRow(head)) return fatal({ reason: 'NO_HEADER' });

  const headers = head.map((h) => clean(h));
  const body = table
    .slice(headerRow)
    .map((cells, i) => ({ cells, row: headerRow + i + 1 }))
    .filter(({ cells }) => !isBlankRow(cells));
  if (body.length === 0) return fatal({ reason: 'NO_ROWS' }, headers);
  if (body.length > ctx.maxRows) return fatal({ reason: 'TOO_MANY_ROWS' }, headers, body.length);
  const width = body.reduce((w, r) => Math.max(w, r.cells.length), headers.length);
  if (width > LEAD_IMPORT_MAX_COLUMNS) return fatal({ reason: 'TOO_MANY_COLUMNS' }, headers);
  while (headers.length < width) headers.push('');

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

  const mapped = new Set(index.values());
  const keys = customKeys(headers);
  const meta = isMetaExport(headers);
  const stages = new Map((ctx.statusMap ?? []).map((s) => [normalizeStatus(s.value), s.stage]));
  const latest = (ctx.now ?? new Date()).getTime() + 86_400_000;

  const rows: ParsedLeadRow[] = [];
  const errors: LeadImportRowError[] = [];
  let errorsTruncated = false;
  let invalidRows = 0;
  let invalidPhoneRows = 0;
  let warningRows = 0;

  for (const { cells, row } of body) {
    const issues: LeadImportRowError[] = [];
    const custom: Record<string, string> = {};
    const cell = (f: LeadImportField): string => {
      const idx = index.get(f);
      return idx === undefined ? '' : clean(cells[idx] ?? '');
    };
    const issue = (
      column: LeadImportField | 'row',
      code: LeadImportErrorCode,
      value: string,
      severity: LeadImportSeverity = 'error',
    ) => issues.push({ row, column, code, value: value.slice(0, 100), severity });
    /** A value the lead field cannot hold: report it and keep it as extra information. */
    const keep = (f: LeadImportField, code: LeadImportErrorCode, value: string) => {
      issue(f, code, value, 'warning');
      custom[keys[index.get(f) as number] as string] = cell(f);
    };

    headers.forEach((_, i) => {
      const v = clean(cells[i] ?? '');
      if (!v || mapped.has(i)) return;
      if (v.length > MAX_CUSTOM_LENGTH) issue('row', 'TOO_LONG', v);
      else custom[keys[i] as string] = v;
    });

    const name = cell('name');
    if (!name) issue('name', 'REQUIRED', '');
    else if (name.length > 120) issue('name', 'TOO_LONG', name);

    // One cell may hold two numbers ("017.. / 018.."), and Meta prefixes them with "p:".
    const phones: NormalizedPhone[] = [];
    const badPhones: Array<{ field: 'phone' | 'phone2'; value: string }> = [];
    for (const f of ['phone', 'phone2'] as const) {
      for (const part of cell(f).split(/[/,;|\r\n]+/)) {
        const raw = part.trim().replace(/^p:\s*/i, '');
        if (!raw) continue;
        const r = normalizePhone(raw);
        if (!r.valid) badPhones.push({ field: f, value: raw });
        else if (phones.length < 5 && !phones.some((p) => p.e164 === r.e164))
          phones.push({ e164: r.e164, primary: phones.length === 0, suspicious: r.suspicious });
      }
    }
    for (const bad of badPhones) {
      if (phones.length > 0) keep(bad.field, 'INVALID_PHONE', bad.value);
      else issue(bad.field, 'INVALID_PHONE', bad.value);
    }
    if (phones.length === 0 && badPhones.length === 0) issue('phone', 'REQUIRED', '');

    const emails: string[] = [];
    const emailRaw = cell('email');
    for (const part of emailRaw.split(/[;,]/).map((s) => s.trim())) {
      if (!part) continue;
      const e = EmailSchema.safeParse(part);
      if (!e.success) keep('email', 'INVALID_EMAIL', part);
      else if (emails.length >= 5) keep('email', 'TOO_MANY', emailRaw);
      else if (!emails.includes(e.data)) emails.push(e.data);
    }

    const text = (f: LeadImportField, max: number): string | null => {
      const v = cell(f);
      if (!v) return null;
      if (v.length <= max) return v;
      keep(f, 'TOO_LONG', v);
      return null;
    };
    const sourceDetail = text('sourceDetail', 200);
    const locationPreference = text('locationPreference', 200);

    const money = (f: 'budgetMin' | 'budgetMax'): number | null => {
      const v = cell(f);
      if (!v) return null;
      const n = parseMoney(v);
      if (n === null) keep(f, 'INVALID_NUMBER', v);
      return n;
    };
    let budgetMin = money('budgetMin');
    const budgetMax = money('budgetMax');
    if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax) {
      keep('budgetMin', 'BUDGET_ORDER', cell('budgetMin'));
      budgetMin = null;
    }

    let flatSize: number | null = null;
    const flatRaw = cell('flatSize');
    if (flatRaw) {
      const n = parseMoney(flatRaw);
      if (n === null || n < 50 || n > 100_000) keep('flatSize', 'INVALID_NUMBER', flatRaw);
      else flatSize = n;
    }

    const choice = <T extends string>(f: LeadImportField, values: readonly T[]): T | null => {
      const v = cell(f);
      if (!v) return null;
      const parsed = parseEnum(v, values);
      if (parsed === null) keep(f, 'INVALID_VALUE', v);
      return parsed;
    };
    const purpose = choice('purpose', LEAD_PURPOSES);
    const timeline = choice('timeline', LEAD_TIMELINES);
    const paymentMode = choice('paymentMode', PAYMENT_MODES);

    const tags: string[] = [];
    for (const t of cell('tags')
      .split(';')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)) {
      if (t.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ -]*$/u.test(t))
        keep('tags', 'INVALID_VALUE', t);
      else if (tags.length >= 10) keep('tags', 'TOO_MANY', cell('tags'));
      else if (!tags.includes(t)) tags.push(t);
    }

    let stage: LeadStage | null = null;
    const statusRaw = cell('status');
    if (statusRaw) {
      stage = stages.get(normalizeStatus(statusRaw)) ?? null;
      if (stage === null) {
        const tag = statusTag(statusRaw);
        if (tag && tags.length < 10 && !tags.includes(tag)) tags.push(tag);
        custom[keys[index.get('status') as number] as string] = statusRaw.slice(0, 500);
      }
    }

    const notes: string[] = [];
    const noteRaw = cell('notes');
    if (noteRaw.length > MAX_NOTES_LENGTH) issue('notes', 'TOO_LONG', noteRaw);
    else
      for (let i = 0; i < noteRaw.length; i += NOTE_CHUNK)
        notes.push(noteRaw.slice(i, i + NOTE_CHUNK));

    let createdAt: string | null = null;
    const createdRaw = cell('createdTime');
    if (createdRaw) {
      createdAt = parseImportDate(createdRaw);
      if (createdAt === null || Date.parse(createdAt) > latest) {
        createdAt = null;
        keep('createdTime', 'INVALID_DATE', createdRaw);
      }
    }

    const id = (f: 'metaLeadId' | 'campaignId' | 'adsetId' | 'adId' | 'formId'): string | null => {
      const v = stripIdPrefix(cell(f));
      if (!v) return null;
      // "1.23457E+17" means a spreadsheet rounded the id: it would match the wrong records.
      if (v.length > 100 || /^\d(\.\d+)?e\+\d+$/i.test(v)) {
        keep(f, 'INVALID_VALUE', v);
        return null;
      }
      return v;
    };
    const touch: ImportTouch = {};
    for (const f of ['campaignId', 'adsetId', 'adId', 'formId'] as const) {
      const v = id(f);
      if (v) touch[f] = v;
    }
    for (const f of ['campaignName', 'adsetName', 'adName', 'formName'] as const) {
      const v = text(f, 200);
      if (v) touch[f] = v;
    }
    const platform = text('platform', 50);
    if (platform) touch.platform = platform;
    const organic = cell('isOrganic').toLowerCase();
    if (organic === 'true' || organic === 'false') touch.isOrganic = organic === 'true';
    else if (organic) keep('isOrganic', 'INVALID_VALUE', organic);
    const metaLeadId = id('metaLeadId');

    if (issues.some((e) => e.severity === 'error')) {
      invalidRows += 1;
      if (issues.some((e) => e.severity === 'error' && e.code === 'INVALID_PHONE'))
        invalidPhoneRows += 1;
    } else if (issues.length > 0) warningRows += 1;
    const isTest = cells.some((c) => c.trim().toLowerCase().startsWith('<test lead:'));
    // Test rows are reported once, as skipped, not as a list of bad values.
    if (isTest) {
      if (issues.some((e) => e.severity === 'error')) {
        invalidRows -= 1;
        if (issues.some((e) => e.code === 'INVALID_PHONE')) invalidPhoneRows -= 1;
      } else if (issues.length > 0) warningRows -= 1;
    } else {
      for (const e of issues) {
        if (errors.length < LEAD_IMPORT_MAX_REPORTED_ERRORS) errors.push(e);
        else errorsTruncated = true;
      }
      if (issues.some((e) => e.severity === 'error')) continue;
    }

    const fingerprint = headers
      .map((h, i) => [h.toLowerCase(), clean(cells[i] ?? '')])
      .filter(([, v]) => v)
      .map((pair) => pair.join('\u001f'))
      .sort()
      .join('\u001e');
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
      notes,
      stage,
      createdAt,
      metaLeadId,
      touch,
      customFields: custom,
      fingerprint,
      isTest,
    });
  }

  return {
    fatal: null,
    totalRows: body.length,
    rows,
    errors,
    errorsTruncated,
    invalidRows,
    invalidPhoneRows,
    warningRows,
    headers,
    headerRow,
    meta,
  };
}

/** The error report people download. Cells that look like formulas are neutralised by `toCsv`. */
export function leadImportErrorsToCsv(errors: readonly LeadImportRowError[]): string {
  return toCsv([
    ['row', 'column', 'result', 'code', 'value'],
    ...errors.map((e) => [e.row, e.column, e.severity, e.code, e.value]),
  ]);
}

export const LEAD_CSV_TEMPLATE = toCsv([
  ['name', 'phone', 'email', 'budgetMax', 'locationPreference', 'tags'],
  ['Rahim Uddin', '01712845679', 'rahim@example.com', 9000000, 'Bashundhara', 'vip;referral'],
  ['Karima Akter', '01812845672', '', '', 'Uttara', ''],
]);

// ---- import results ----------------------------------------------------------------------------
export const LeadImportRowErrorSchema = z.object({
  row: z.number(),
  column: z.enum([...LEAD_IMPORT_FIELDS, 'row']),
  code: z.enum(LEAD_IMPORT_ERROR_CODES),
  value: z.string(),
  severity: z.enum(LEAD_IMPORT_SEVERITIES),
});

export const LeadImportSummarySchema = z.object({
  /** Not set for a dry run: nothing was stored. */
  batchId: z.string().nullable(),
  dryRun: z.boolean(),
  fileName: z.string(),
  totalRows: z.number(),
  /** Rows that would be / were new leads. */
  created: z.number(),
  /** Duplicates merged into an existing lead (in the database or earlier in the file). */
  merged: z.number(),
  /** Existing leads that had no Meta attribution and got it from the file. */
  enriched: z.number(),
  /** Rows left alone: already imported, repeated, test leads, or duplicates when skipping. */
  skipped: z.number(),
  /** Rows not imported because of a problem (invalidPhone is part of this). */
  invalid: z.number(),
  invalidPhone: z.number(),
  /** Imported rows with a value that could only be kept as extra information. */
  warnings: z.number(),
  /** Rows that were valid but could not be saved (should be 0). */
  failed: z.number(),
  errors: z.array(LeadImportRowErrorSchema),
  errorsTruncated: z.boolean(),
  status: z.enum(['dry_run', 'running', 'completed', 'failed']),
  createdAt: z.string().nullable(),
});
export type LeadImportSummary = z.infer<typeof LeadImportSummarySchema>;

// ---- saved mapping templates -------------------------------------------------------------------
export const MatchImportTemplateBodySchema = z.object({
  headers: z.array(z.string().max(500)).min(1).max(LEAD_IMPORT_MAX_COLUMNS),
});

export const LeadImportTemplateSchema = z.object({
  mapping: z.partialRecord(z.enum(LEAD_IMPORT_FIELDS), z.string()),
  statusMap: LeadImportStatusMapSchema,
  source: LeadSourceSchema,
  duplicates: z.enum(LEAD_IMPORT_DUPLICATE_MODES),
  consentSource: z.string().nullable(),
  updatedAt: z.string(),
});
export type LeadImportTemplate = z.infer<typeof LeadImportTemplateSchema>;
export const MatchImportTemplateResultSchema = z.object({
  template: LeadImportTemplateSchema.nullable(),
});
