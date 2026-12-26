import { describe, expect, it } from 'vitest';
import {
  CsvParseError,
  IMPORT_MAX_REPORTED_ERRORS,
  UNIT_CSV_TEMPLATE,
  csvCell,
  importErrorsToCsv,
  parseCsv,
  validateUnitCsv,
} from './index';
import type { UnitCsvContext } from './index';

const ctx = (over: Partial<UnitCsvContext> = {}): UnitCsvContext => ({
  blockNames: new Set(['block a', 'block b']),
  existingUnitNos: new Set(),
  maxRows: 100,
  ...over,
});
const HEADER = 'unitNo,block,unitType,floor,sizeSqft,bedrooms,facing,price';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');

describe('parseCsv', () => {
  it.each([
    [
      'plain',
      'a,b\n1,2',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'CRLF',
      'a,b\r\n1,2\r\n',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'CR only',
      'a,b\r1,2',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'BOM',
      '\uFEFFa,b\n1,2',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'quoted comma',
      'a,b\n"1,5",2',
      [
        ['a', 'b'],
        ['1,5', '2'],
      ],
    ],
    ['escaped quote', 'a\n"say ""hi"""', [['a'], ['say "hi"']]],
    [
      'embedded newline',
      'a,b\n"line1\nline2",2',
      [
        ['a', 'b'],
        ['line1\nline2', '2'],
      ],
    ],
    ['blank lines are skipped', 'a\n\n\n1\n', [['a'], ['1']]],
    [
      'empty cells kept',
      'a,b,c\n1,,3',
      [
        ['a', 'b', 'c'],
        ['1', '', '3'],
      ],
    ],
    [
      'trailing comma',
      'a,b\n1,',
      [
        ['a', 'b'],
        ['1', ''],
      ],
    ],
    ['quoted empty cell is a row', 'a\n""', [['a'], ['']]],
    ['empty input', '', []],
    ['only newlines', '\n\r\n\n', []],
  ])('%s', (_name, input, expected) => {
    expect(parseCsv(input)).toEqual(expected);
  });

  it('rejects an unterminated quote', () => {
    expect(() => parseCsv('a\n"oops')).toThrow(CsvParseError);
  });
});

describe('csvCell', () => {
  it.each([
    ['plain', 'abc', '"abc"'],
    ['quote', 'a"b', '"a""b"'],
    ['formula =', '=SUM(A1)', `"'=SUM(A1)"`],
    ['formula +', '+1', `"'+1"`],
    ['formula -', '-1+2', `"'-1+2"`],
    ['formula @', '@x', `"'@x"`],
    ['null', null, '""'],
    ['number', 5, '"5"'],
  ])('%s', (_n, input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });
});

describe('validateUnitCsv: file level', () => {
  it('an empty file is rejected', () => {
    expect(validateUnitCsv('', ctx()).fatal).toEqual({ reason: 'EMPTY_FILE' });
    expect(validateUnitCsv('\n\n', ctx()).fatal).toEqual({ reason: 'EMPTY_FILE' });
    expect(validateUnitCsv('  \n \uFEFF', ctx()).fatal).toEqual({ reason: 'EMPTY_FILE' });
  });
  it('a header with no rows is rejected', () => {
    expect(validateUnitCsv(HEADER, ctx()).fatal).toEqual({ reason: 'NO_ROWS' });
  });
  it('missing required columns are named', () => {
    const r = validateUnitCsv('unitNo,price\nA1,5', ctx());
    expect(r.fatal).toEqual({
      reason: 'MISSING_COLUMNS',
      columns: ['floor', 'sizeSqft', 'bedrooms'],
    });
  });
  it('duplicate columns are rejected, unknown columns are ignored and reported', () => {
    expect(validateUnitCsv('unitNo,floor,floor,sizeSqft,bedrooms,price\n', ctx()).fatal).toEqual({
      reason: 'DUPLICATE_COLUMNS',
      columns: ['floor'],
    });
    const r = validateUnitCsv(
      'unitNo,floor,sizeSqft,bedrooms,price,Notes\nA1,1,900,2,100,hi',
      ctx(),
    );
    expect(r.fatal).toBeNull();
    expect(r.ignoredColumns).toEqual(['Notes']);
    expect(r.rows).toHaveLength(1);
  });
  it('headers are case-insensitive and trimmed', () => {
    const r = validateUnitCsv(' UNITNO , Floor ,SIZESQFT,Bedrooms,PRICE\nA1,1,900,2,100', ctx());
    expect(r.rows).toHaveLength(1);
  });
  it('too many rows is rejected before any row is looked at', () => {
    const rows = Array.from({ length: 6 }, (_, i) => `U${i},,,1,900,2,,100`);
    expect(validateUnitCsv(csv(...rows), ctx({ maxRows: 5 })).fatal).toEqual({
      reason: 'TOO_MANY_ROWS',
    });
  });
  it('an unterminated quote is a file error', () => {
    expect(validateUnitCsv(csv('A1,,,1,900,2,,"100'), ctx()).fatal).toEqual({
      reason: 'UNTERMINATED_QUOTE',
    });
  });
  it('the template validates cleanly', () => {
    const r = validateUnitCsv(UNIT_CSV_TEMPLATE, ctx());
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
  });
});

describe('validateUnitCsv: rows', () => {
  it('parses a valid row, including grouped numbers and word facings', () => {
    const r = validateUnitCsv(
      csv('a-101,Block A,penthouse,12,"1,250.5",4,North East,"85,00,000"'),
      ctx(),
    );
    // "85,00,000" is not a valid thousands grouping, so the price is rejected...
    expect(r.errors.map((e) => [e.column, e.code])).toEqual([['price', 'INVALID_NUMBER']]);
    const ok = validateUnitCsv(
      csv('a-101,Block A,penthouse,12,"1,250.5",4,North East,"8,500,000"'),
      ctx(),
    );
    expect(ok.errors).toEqual([]);
    expect(ok.rows[0]).toMatchObject({
      row: 2,
      unitNo: 'a-101',
      blockName: 'Block A',
      unitType: 'PENTHOUSE',
      floor: 12,
      sizeSqft: 1250.5,
      bedrooms: 4,
      facing: 'NE',
      price: 8_500_000,
    });
  });

  it('optional cells default sensibly', () => {
    const r = validateUnitCsv(csv('A1,,,0,500,0,,1000'), ctx());
    expect(r.rows[0]).toMatchObject({ blockName: null, unitType: 'APARTMENT', facing: null });
  });

  const bad: Array<[string, string, string, string]> = [
    ['empty unit number', ',,,1,900,2,,100', 'unitNo', 'REQUIRED'],
    ['markup in unit number', '<b>,,,1,900,2,,100', 'unitNo', 'INVALID_FORMAT'],
    ['unit number too long', `${'A'.repeat(31)},,,1,900,2,,100`, 'unitNo', 'TOO_LONG'],
    ['unknown block', 'A1,Block Z,,1,900,2,,100', 'block', 'UNKNOWN_BLOCK'],
    ['unknown type', 'A1,,castle,1,900,2,,100', 'unitType', 'INVALID_ENUM'],
    ['text floor', 'A1,,,one,900,2,,100', 'floor', 'INVALID_NUMBER'],
    ['fractional floor', 'A1,,,1.5,900,2,,100', 'floor', 'INVALID_INTEGER'],
    ['floor out of range', 'A1,,,300,900,2,,100', 'floor', 'OUT_OF_RANGE'],
    ['missing floor', 'A1,,,,900,2,,100', 'floor', 'REQUIRED'],
    ['hex size', 'A1,,,1,0x10,2,,100', 'sizeSqft', 'INVALID_NUMBER'],
    ['scientific size', 'A1,,,1,1e3,2,,100', 'sizeSqft', 'INVALID_NUMBER'],
    ['zero size', 'A1,,,1,0,2,,100', 'sizeSqft', 'OUT_OF_RANGE'],
    ['negative size', 'A1,,,1,-5,2,,100', 'sizeSqft', 'OUT_OF_RANGE'],
    ['NaN size', 'A1,,,1,NaN,2,,100', 'sizeSqft', 'INVALID_NUMBER'],
    ['too many bedrooms', 'A1,,,1,900,99,,100', 'bedrooms', 'OUT_OF_RANGE'],
    ['negative bedrooms', 'A1,,,1,900,-1,,100', 'bedrooms', 'OUT_OF_RANGE'],
    ['bad facing', 'A1,,,1,900,2,UP,100', 'facing', 'INVALID_ENUM'],
    ['text price', 'A1,,,1,900,2,,cheap', 'price', 'INVALID_NUMBER'],
    ['fractional price', 'A1,,,1,900,2,,99.5', 'price', 'INVALID_INTEGER'],
    ['zero price', 'A1,,,1,900,2,,0', 'price', 'OUT_OF_RANGE'],
    ['price beyond a trillion', 'A1,,,1,900,2,,9999999999999', 'price', 'OUT_OF_RANGE'],
    ['missing price', 'A1,,,1,900,2,,', 'price', 'REQUIRED'],
  ];
  it.each(bad)('%s', (_name, line, column, code) => {
    const r = validateUnitCsv(csv(line), ctx());
    expect(r.rows).toHaveLength(0);
    expect(r.invalidRows).toBe(1);
    expect(r.errors).toEqual([expect.objectContaining({ row: 2, column, code })]);
  });

  it('a row with the wrong column count is reported', () => {
    const r = validateUnitCsv(csv('A1,,,1,900'), ctx());
    expect(r.errors.map((e) => e.code)).toContain('COLUMN_COUNT');
  });

  it('flags duplicates inside the file (case-insensitive): the first stays valid', () => {
    const r = validateUnitCsv(
      csv('A1,,,1,900,2,,100', 'a1,,,2,900,2,,100', 'B1,,,1,900,2,,100'),
      ctx(),
    );
    expect(r.rows.map((x) => x.unitNo)).toEqual(['A1', 'B1']);
    expect(r.errors).toEqual([expect.objectContaining({ row: 3, code: 'DUPLICATE_IN_FILE' })]);
  });

  it('flags units that already exist in the project', () => {
    const r = validateUnitCsv(csv('A1,,,1,900,2,,100'), ctx({ existingUnitNos: new Set(['A1']) }));
    expect(r.errors).toEqual([expect.objectContaining({ code: 'DUPLICATE_EXISTING' })]);
  });

  it('reports several problems on one row, counts the row once', () => {
    const r = validateUnitCsv(csv('A1,Nope,castle,x,y,z,UP,w'), ctx());
    expect(r.invalidRows).toBe(1);
    expect(r.errors.length).toBe(7);
  });

  it('mixes valid and invalid rows and keeps true row numbers', () => {
    const r = validateUnitCsv(
      csv('A1,,,1,900,2,,100', 'A2,,,x,900,2,,100', 'A3,,,1,900,2,,100'),
      ctx(),
    );
    expect(r.totalRows).toBe(3);
    expect(r.rows.map((x) => x.row)).toEqual([2, 4]);
    expect(r.errors[0]?.row).toBe(3);
  });

  it('caps the reported errors but keeps exact counts', () => {
    const n = IMPORT_MAX_REPORTED_ERRORS + 500;
    const lines = Array.from({ length: n }, (_, i) => `U${i},,,x,900,2,,100`);
    const r = validateUnitCsv(csv(...lines), ctx({ maxRows: 10_000 }));
    expect(r.invalidRows).toBe(n);
    expect(r.errors).toHaveLength(IMPORT_MAX_REPORTED_ERRORS);
    expect(r.errorsTruncated).toBe(true);
  });

  it('truncates echoed values', () => {
    const r = validateUnitCsv(csv(`A1,,,${'9'.repeat(200)},900,2,,100`), ctx());
    expect(r.errors[0]?.value.length).toBeLessThanOrEqual(60);
  });
});

describe('importErrorsToCsv', () => {
  it('writes a BOM, a header, plain-English errors and neutralises formulas', () => {
    const out = importErrorsToCsv([
      { row: 3, column: 'unitNo', code: 'DUPLICATE_IN_FILE', value: '=HYPERLINK("x")' },
    ]);
    expect(out.startsWith('\uFEFF"row","column","error","value"')).toBe(true);
    expect(out).toContain('"3","unitNo","Duplicate unit number in this file"');
    expect(out).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
