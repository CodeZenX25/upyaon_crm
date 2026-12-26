import { CsvParseError, parseCsv, toCsv } from './csv';
import {
  IMPORT_MAX_REPORTED_ERRORS,
  UNIT_FACINGS,
  UNIT_NO_PATTERN,
  UNIT_TYPES,
  type ImportErrorCode,
  type ImportFileReason,
  type ImportRowError,
  type UnitFacing,
  type UnitType,
} from './inventory';

export const UNIT_CSV_COLUMNS = [
  'unitNo',
  'block',
  'unitType',
  'floor',
  'sizeSqft',
  'bedrooms',
  'facing',
  'price',
] as const;
type Column = (typeof UNIT_CSV_COLUMNS)[number];
export const UNIT_CSV_REQUIRED: readonly Column[] = [
  'unitNo',
  'floor',
  'sizeSqft',
  'bedrooms',
  'price',
];

/** What the "download template" button gives people. */
export const UNIT_CSV_TEMPLATE = toCsv([
  [...UNIT_CSV_COLUMNS],
  ['A-101', 'Block A', 'APARTMENT', 1, 1250, 3, 'S', 8500000],
  ['A-102', 'Block A', 'APARTMENT', 1, 980, 2, 'E', 6900000],
]);

export interface ParsedUnitRow {
  row: number;
  unitNo: string;
  blockName: string | null;
  unitType: UnitType;
  floor: number;
  sizeSqft: number;
  bedrooms: number;
  facing: UnitFacing | null;
  price: number;
}

export type UnitCsvFatal =
  | { reason: Exclude<ImportFileReason, 'MISSING_COLUMNS' | 'DUPLICATE_COLUMNS'> }
  | { reason: 'MISSING_COLUMNS' | 'DUPLICATE_COLUMNS'; columns: string[] };

export interface UnitCsvResult {
  /** Set when the file as a whole is unusable; nothing else is meaningful then. */
  fatal: UnitCsvFatal | null;
  totalRows: number;
  rows: ParsedUnitRow[];
  /** Capped at IMPORT_MAX_REPORTED_ERRORS. */
  errors: ImportRowError[];
  /** True when some errors were dropped because of the cap. */
  errorsTruncated: boolean;
  /** Rows with at least one error (exact, even when `errors` is capped). */
  invalidRows: number;
  ignoredColumns: string[];
}

export interface UnitCsvContext {
  /** Lower-cased block name -> block id. A non-empty "block" cell must exist here. */
  blockNames: ReadonlySet<string>;
  /** Normalised (see `normalizeUnitNo`) unit numbers already in the project. */
  existingUnitNos: ReadonlySet<string>;
  maxRows: number;
}

export const normalizeUnitNo = (v: string): string => v.trim().toUpperCase();

const FACING_WORDS: Record<string, UnitFacing> = {
  NORTH: 'N',
  NORTHEAST: 'NE',
  EAST: 'E',
  SOUTHEAST: 'SE',
  SOUTH: 'S',
  SOUTHWEST: 'SW',
  WEST: 'W',
  NORTHWEST: 'NW',
};

const emptyResult = (
  fatal: UnitCsvFatal,
  totalRows = 0,
  ignored: string[] = [],
): UnitCsvResult => ({
  fatal,
  totalRows,
  rows: [],
  errors: [],
  errorsTruncated: false,
  invalidRows: 0,
  ignoredColumns: ignored,
});

type Parsed<T> = { ok: true; value: T } | { ok: false; code: ImportErrorCode };

function parseNumber(raw: string): Parsed<number> {
  const s = raw.trim().replace(/^(\d{1,3}(?:,\d{3})+)(\.\d+)?$/, (m) => m.replace(/,/g, ''));
  if (!/^-?\d+(\.\d+)?$/.test(s)) return { ok: false, code: 'INVALID_NUMBER' };
  const n = Number(s);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, code: 'INVALID_NUMBER' };
}

function parseInteger(raw: string): Parsed<number> {
  const n = parseNumber(raw);
  if (!n.ok) return n;
  return Number.isInteger(n.value) ? n : { ok: false, code: 'INVALID_INTEGER' };
}

/**
 * Validate a units CSV row by row. Pure function: the caller supplies what already exists
 * (block names, unit numbers). A row is valid only if it has no error; the first of two duplicate
 * unit numbers wins and later copies are reported.
 */
export function validateUnitCsv(text: string, ctx: UnitCsvContext): UnitCsvResult {
  if (text.replace(/\uFEFF/g, '').trim() === '') return emptyResult({ reason: 'EMPTY_FILE' });
  let table: string[][];
  try {
    table = parseCsv(text);
  } catch (err) {
    if (err instanceof CsvParseError) return emptyResult({ reason: err.reason });
    throw err;
  }
  const [header, ...body] = table;
  if (!header) return emptyResult({ reason: 'EMPTY_FILE' });

  const names = header.map((h) => h.trim());
  const lower = names.map((h) => h.toLowerCase());
  const byName = new Map<string, number>();
  const dupes = new Set<string>();
  const known = new Map(UNIT_CSV_COLUMNS.map((c) => [c.toLowerCase(), c] as const));
  const ignoredColumns: string[] = [];
  lower.forEach((h, i) => {
    const col = known.get(h);
    if (!col) return void ignoredColumns.push(names[i] ?? '');
    if (byName.has(col)) dupes.add(col);
    else byName.set(col, i);
  });
  if (dupes.size > 0)
    return emptyResult({ reason: 'DUPLICATE_COLUMNS', columns: [...dupes] }, 0, ignoredColumns);
  const missing = UNIT_CSV_REQUIRED.filter((c) => !byName.has(c));
  if (missing.length > 0)
    return emptyResult({ reason: 'MISSING_COLUMNS', columns: [...missing] }, 0, ignoredColumns);
  if (body.length === 0) return emptyResult({ reason: 'NO_ROWS' }, 0, ignoredColumns);
  if (body.length > ctx.maxRows)
    return emptyResult({ reason: 'TOO_MANY_ROWS' }, body.length, ignoredColumns);

  const rows: ParsedUnitRow[] = [];
  const errors: ImportRowError[] = [];
  let invalidRows = 0;
  let errorsTruncated = false;
  const seen = new Set<string>();

  body.forEach((cells, index) => {
    const rowNo = index + 2; // header is row 1
    const problems: ImportRowError[] = [];
    const fail = (column: Column | 'row', code: ImportErrorCode, value = '') =>
      void problems.push({ row: rowNo, column, code, value: value.slice(0, 60) });
    const cell = (c: Column): string => {
      const i = byName.get(c);
      return i === undefined ? '' : (cells[i] ?? '').trim();
    };

    if (cells.length !== header.length) fail('row', 'COLUMN_COUNT', String(cells.length));

    // unitNo
    const unitNo = cell('unitNo');
    if (unitNo === '') fail('unitNo', 'REQUIRED');
    else if (unitNo.length > 30) fail('unitNo', 'TOO_LONG', unitNo);
    else if (!UNIT_NO_PATTERN.test(unitNo)) fail('unitNo', 'INVALID_FORMAT', unitNo);
    else {
      const key = normalizeUnitNo(unitNo);
      if (seen.has(key)) fail('unitNo', 'DUPLICATE_IN_FILE', unitNo);
      else if (ctx.existingUnitNos.has(key)) fail('unitNo', 'DUPLICATE_EXISTING', unitNo);
    }

    // block (optional)
    const block = cell('block');
    if (block !== '' && !ctx.blockNames.has(block.toLowerCase()))
      fail('block', 'UNKNOWN_BLOCK', block);

    // unitType (optional, default APARTMENT)
    let unitType: UnitType = 'APARTMENT';
    const typeRaw = cell('unitType');
    if (typeRaw !== '') {
      const t = UNIT_TYPES.find((x) => x === typeRaw.toUpperCase().replace(/[\s-]+/g, '_'));
      if (t) unitType = t;
      else fail('unitType', 'INVALID_ENUM', typeRaw);
    }

    // floor
    let floor = 0;
    const floorRaw = cell('floor');
    if (floorRaw === '') fail('floor', 'REQUIRED');
    else {
      const f = parseInteger(floorRaw);
      if (!f.ok) fail('floor', f.code, floorRaw);
      else if (f.value < -5 || f.value > 200) fail('floor', 'OUT_OF_RANGE', floorRaw);
      else floor = f.value;
    }

    // sizeSqft
    let sizeSqft = 0;
    const sizeRaw = cell('sizeSqft');
    if (sizeRaw === '') fail('sizeSqft', 'REQUIRED');
    else {
      const s = parseNumber(sizeRaw);
      if (!s.ok) fail('sizeSqft', s.code, sizeRaw);
      else if (s.value <= 0 || s.value > 1_000_000) fail('sizeSqft', 'OUT_OF_RANGE', sizeRaw);
      else sizeSqft = s.value;
    }

    // bedrooms
    let bedrooms = 0;
    const bedRaw = cell('bedrooms');
    if (bedRaw === '') fail('bedrooms', 'REQUIRED');
    else {
      const b = parseInteger(bedRaw);
      if (!b.ok) fail('bedrooms', b.code, bedRaw);
      else if (b.value < 0 || b.value > 20) fail('bedrooms', 'OUT_OF_RANGE', bedRaw);
      else bedrooms = b.value;
    }

    // facing (optional)
    let facing: UnitFacing | null = null;
    const facingRaw = cell('facing');
    if (facingRaw !== '') {
      const up = facingRaw.toUpperCase().replace(/[\s-]+/g, '');
      const f = UNIT_FACINGS.find((x) => x === up) ?? FACING_WORDS[up];
      if (f) facing = f;
      else fail('facing', 'INVALID_ENUM', facingRaw);
    }

    // price
    let price = 0;
    const priceRaw = cell('price');
    if (priceRaw === '') fail('price', 'REQUIRED');
    else {
      const p = parseInteger(priceRaw);
      if (!p.ok) fail('price', p.code, priceRaw);
      else if (p.value < 1 || p.value > 1_000_000_000_000) fail('price', 'OUT_OF_RANGE', priceRaw);
      else price = p.value;
    }

    if (problems.length > 0) {
      invalidRows++;
      for (const p of problems) {
        if (errors.length < IMPORT_MAX_REPORTED_ERRORS) errors.push(p);
        else errorsTruncated = true;
      }
      return;
    }
    seen.add(normalizeUnitNo(unitNo));
    rows.push({
      row: rowNo,
      unitNo,
      blockName: block === '' ? null : block,
      unitType,
      floor,
      sizeSqft,
      bedrooms,
      facing,
      price,
    });
  });

  return {
    fatal: null,
    totalRows: body.length,
    rows,
    errors,
    errorsTruncated,
    invalidRows,
    ignoredColumns,
  };
}

/** Plain-English wording for the downloadable report (the on-screen list is translated by the UI). */
export const IMPORT_ERROR_TEXT: Readonly<Record<ImportErrorCode, string>> = {
  REQUIRED: 'A value is required',
  INVALID_NUMBER: 'Not a valid number',
  INVALID_INTEGER: 'Must be a whole number',
  OUT_OF_RANGE: 'Value is out of the allowed range',
  INVALID_ENUM: 'Not one of the allowed values',
  INVALID_FORMAT: 'Invalid format (letters, digits and - _ . / only)',
  TOO_LONG: 'Value is too long',
  COLUMN_COUNT: 'Row has a different number of columns than the header',
  DUPLICATE_IN_FILE: 'Duplicate unit number in this file',
  DUPLICATE_EXISTING: 'A unit with this number already exists in the project',
  UNKNOWN_BLOCK: 'Block does not exist in this project',
};

/** CSV text for "download error report". Formula-safe, with a BOM so Excel reads UTF-8 correctly. */
export function importErrorsToCsv(errors: readonly ImportRowError[]): string {
  return (
    '\uFEFF' +
    toCsv([
      ['row', 'column', 'error', 'value'],
      ...errors.map((e) => [e.row, e.column, IMPORT_ERROR_TEXT[e.code], e.value]),
    ])
  );
}
