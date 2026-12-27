import { describe, expect, it } from 'vitest';
import {
  LEAD_CSV_TEMPLATE,
  LeadImportBodySchema,
  guessLeadMapping,
  leadImportErrorsToCsv,
  validateLeadCsv,
} from './index';

const FULL = { name: 'Name', phone: 'Phone', email: 'Email', budgetMax: 'Budget', tags: 'Tags' };
const run = (
  csv: string,
  maxRows = 5000,
  mapping: Record<string, string> = { name: 'Name', phone: 'Phone' },
) => validateLeadCsv(csv, { mapping, maxRows });

describe('validateLeadCsv', () => {
  it('parses good rows, flags bad ones and keeps row numbers', () => {
    const r = run(
      [
        'Name,Phone,Email,Budget,Tags',
        'Rahim,01712845679,r@x.com,"90,00,000",vip;hot',
        ',01812845672,,,',
        'Karima,12,,,',
        'Salam,01912845673,bad-email,abc,',
      ].join('\n'),
      5000,
      FULL,
    );
    expect(r.fatal).toBeNull();
    expect(r.totalRows).toBe(4);
    // a bad name or phone rejects the row; a bad email or budget only loses that field
    expect(r.rows.map((x) => x.row)).toEqual([2, 5]);
    expect(r.rows[0]).toMatchObject({ row: 2, budgetMax: 9000000, tags: ['vip', 'hot'] });
    expect(r.rows[1]).toMatchObject({
      emails: [],
      budgetMax: null,
      customFields: { Email: 'bad-email', Budget: 'abc' },
    });
    expect(r.invalidRows).toBe(2);
    expect(r.warningRows).toBe(1);
    expect(r.errors.map((e) => [e.row, e.column, e.code])).toEqual([
      [3, 'name', 'REQUIRED'],
      [4, 'phone', 'INVALID_PHONE'],
      [5, 'email', 'INVALID_EMAIL'],
      [5, 'budgetMax', 'INVALID_NUMBER'],
    ]);
  });
  it('keeps in-file duplicates as valid rows (the importer decides what they do)', () => {
    const r = run('Name,Phone\nA,01712845679\nB,+8801712845679');
    expect(r.rows.map((x) => x.phones[0]?.e164)).toEqual(['+8801712845679', '+8801712845679']);
  });
  it('reports file-level problems', () => {
    expect(run('').fatal).toEqual({ reason: 'EMPTY_FILE' });
    expect(run('Name,Phone').fatal).toEqual({ reason: 'NO_ROWS' });
    expect(run('Name,Phone\nA,1\nB,2', 1).fatal).toEqual({ reason: 'TOO_MANY_ROWS' });
    expect(run('Name,Mobile\nA,1').fatal).toEqual({
      reason: 'COLUMN_NOT_FOUND',
      columns: ['Phone'],
    });
    expect(run('Name,Phone,Phone\nA,1,2').fatal).toMatchObject({ reason: 'DUPLICATE_COLUMNS' });
    expect(run('Name,Phone\n"A,1').fatal).toEqual({ reason: 'MALFORMED_CSV' });
  });
  it('handles a BOM and CRLF', () => {
    const r = run('\uFEFFName,Phone\r\nA,01712845679\r\n');
    expect(r.rows).toHaveLength(1);
  });
  it('caps reported errors but counts every invalid row', () => {
    const lines = ['Name,Phone', ...Array.from({ length: 2500 }, () => ',x')];
    const r = run(lines.join('\n'), 5000);
    expect(r.invalidRows).toBe(2500);
    expect(r.errors.length).toBe(2000);
    expect(r.errorsTruncated).toBe(true);
  });
  it('neutralises formulas in the error report', () => {
    const r = run('Name,Phone\nA,=1+1\nB,@evil');
    const csv = leadImportErrorsToCsv(r.errors);
    expect(csv).toContain(`"'=1+1"`);
    expect(csv.split('\r\n')[0]).toBe('"row","column","result","code","value"');
  });
  it('template validates cleanly with the guessed mapping', () => {
    const headers =
      LEAD_CSV_TEMPLATE.split('\r\n')[0]
        ?.split(',')
        .map((h) => h.replace(/"/g, '')) ?? [];
    const m = guessLeadMapping(headers);
    expect(m).toMatchObject({
      name: 'name',
      phone: 'phone',
      email: 'email',
      budgetMax: 'budgetMax',
    });
    const r = validateLeadCsv(LEAD_CSV_TEMPLATE, { mapping: m, maxRows: 100 });
    expect(r.fatal).toBeNull();
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
  });
});

describe('LeadImportBodySchema', () => {
  it('requires name and phone in the mapping and defaults to no consent assumption', () => {
    expect(LeadImportBodySchema.safeParse({ csv: 'x', mapping: { name: 'n' } }).success).toBe(
      false,
    );
    const r = LeadImportBodySchema.parse({ csv: 'x', mapping: { name: 'n', phone: 'p' } });
    expect(r).toMatchObject({
      source: 'import',
      dryRun: false,
      duplicates: 'merge',
      autoAssign: true,
    });
    expect(r.consent).toBeUndefined();
  });
});
