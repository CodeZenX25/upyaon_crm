import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decodeSpreadsheetText,
  detectDelimiter,
  detectHeaderRow,
  guessLeadMapping,
  headerSignature,
  isMetaExport,
  parseImportDate,
  readLeadTable,
  statusTag,
  suggestStage,
  validateLeadCsv,
} from './index';

const fixture = (name: string) =>
  decodeSpreadsheetText(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const parse = (text: string, over: Partial<Parameters<typeof validateLeadCsv>[1]> = {}) => {
  const table = readLeadTable(text);
  const row = over.headerRow ?? detectHeaderRow(table) ?? 1;
  const mapping = guessLeadMapping(table[row - 1] ?? []);
  return validateLeadCsv(text, { mapping, maxRows: 6000, ...over });
};

describe('column aliases', () => {
  it.each([
    [['name', 'phone', 'email', 'status', 'notes']],
    [['Full_Name', 'Phone Number:', 'E-mail', 'STATUS', 'Call Note']],
    [['নাম', 'মোবাইল নম্বর', 'ইমেইল', 'স্ট্যাটাস', 'কথোপকথন / নোট']],
    [['  full name ', 'ফোন', 'email address', 'lead_status', 'মন্তব্য']],
  ])('maps %j', (headers) => {
    const m = guessLeadMapping(headers);
    expect(Object.keys(m).sort()).toEqual(['email', 'name', 'notes', 'phone', 'status']);
  });

  it('uses a WhatsApp number as the phone, or as the second phone when there is one', () => {
    expect(guessLeadMapping(['full_name', 'whatsapp_number']).phone).toBe('whatsapp_number');
    expect(guessLeadMapping(['name', 'whatsapp_number', 'phone_number'])).toMatchObject({
      phone: 'phone_number',
      phone2: 'whatsapp_number',
    });
  });

  it('maps ad columns only for a Meta export', () => {
    expect(guessLeadMapping(['id', 'name', 'phone']).metaLeadId).toBeUndefined();
    const headers = ['leads_center_id', 'created_time', 'ad_id', 'adset_id', 'campaign_id'];
    expect(isMetaExport(headers)).toBe(false);
    expect(isMetaExport([...headers, 'form_id'])).toBe(true);
    expect(guessLeadMapping([...headers, 'form_id'])).toMatchObject({
      metaLeadId: 'leads_center_id',
      createdTime: 'created_time',
      campaignId: 'campaign_id',
    });
  });

  it('gives the same signature whatever the column order and punctuation', () => {
    expect(headerSignature(['Name', 'Phone_Number'])).toBe(
      headerSignature(['phone number', 'name']),
    );
    expect(headerSignature(['Name', 'Phone'])).not.toBe(headerSignature(['Name', 'Email']));
  });
});

describe('header row detection', () => {
  const data = 'Rahim,01712845679';
  it.each([1, 2, 5])('finds a header on row %i', (row) => {
    const above = Array.from({ length: row - 1 }, (_, i) => (i % 2 ? '' : 'December lead list,'));
    const text = [...above, 'Name,Phone', data].join('\n');
    expect(detectHeaderRow(readLeadTable(text))).toBe(row);
    const r = parse(text);
    expect(r.headerRow).toBe(row);
    expect(r.rows.map((x) => x.row)).toEqual([row + 1]);
  });

  it('reports a file with no detectable header', () => {
    const text = 'Rahim,01712845679\nKarima,01812845672';
    expect(detectHeaderRow(readLeadTable(text))).toBeNull();
    expect(validateLeadCsv(text, { mapping: {}, maxRows: 10 }).fatal).toEqual({
      reason: 'NO_HEADER',
    });
  });

  it('lets the person choose the row, and rejects a row that is not there', () => {
    const text = 'x,y\nPerson,Cell\nRahim,01712845679';
    const mapping = { name: 'Person', phone: 'Cell' };
    expect(validateLeadCsv(text, { mapping, maxRows: 10, headerRow: 2 }).rows).toHaveLength(1);
    expect(validateLeadCsv(text, { mapping, maxRows: 10, headerRow: 9 }).fatal).toEqual({
      reason: 'NO_HEADER',
    });
  });
});

describe('messy files', () => {
  it('reads a BOM, CRLF, quoted commas and newlines, and ignores blank rows', () => {
    const r = parse(
      '\uFEFFName,Phone,Notes\r\n\r\n"Uddin, Rahim",01712845679,"line 1\r\nline 2, ""quoted"""\r\n,,\r\nKarima,01812845672,\r\n',
    );
    expect(r.rows.map((x) => [x.row, x.name])).toEqual([
      [3, 'Uddin, Rahim'],
      [5, 'Karima'],
    ]);
    expect(r.rows[0]?.notes).toEqual(['line 1\r\nline 2, "quoted"']);
    expect(r.totalRows).toBe(2);
  });

  it('decodes UTF-16 either way round and detects tabs and semicolons', () => {
    const le = Buffer.from('\uFEFFName\tPhone', 'utf16le');
    expect(decodeSpreadsheetText(le)).toBe('Name\tPhone');
    expect(decodeSpreadsheetText(Buffer.from(le).swap16())).toBe('Name\tPhone');
    expect(detectDelimiter('a\tb\tc,d\n')).toBe('\t');
    expect(detectDelimiter('a;b;"x,y,z"\n')).toBe(';');
    expect(detectDelimiter('a,b\n')).toBe(',');
  });
});

describe('dates', () => {
  it.each([
    ['2026-12-13T23:15:00-08:00', '2026-12-14T07:15:00.000Z'],
    ['2026-12-13T10:00:00+0600', '2026-12-13T04:00:00.000Z'],
    ['2026-12-13T10:00:00Z', '2026-12-13T10:00:00.000Z'],
    ['2026-12-13 10:00', '2026-12-13T04:00:00.000Z'], // no offset: Bangladesh time
    ['13/12/2026', '2026-12-12T18:00:00.000Z'], // day first
    ['১৩/১২/২০২৬', '2026-12-12T18:00:00.000Z'],
  ])('reads %s as UTC', (raw, iso) => expect(parseImportDate(raw)).toBe(iso));

  it.each(['31/02/2026', '2026-13-01', 'yesterday', '1/1/1990', '2026-12-13T25:00:00Z'])(
    'rejects %s',
    (raw) => expect(parseImportDate(raw)).toBeNull(),
  );

  it('keeps an unreadable or future date as extra information instead of rejecting the row', () => {
    const r = parse('Name,Phone,Date\nA,01712845679,2999-01-01');
    expect(r.rows[0]).toMatchObject({ createdAt: null, customFields: { Date: '2999-01-01' } });
    expect(r.errors).toMatchObject([{ code: 'INVALID_DATE', severity: 'warning' }]);
  });
});

describe('values', () => {
  it('strips p: and id prefixes, and splits two numbers in one cell', () => {
    const r = parse(
      'id,created_time,ad_id,adset_id,campaign_id,form_id,full_name,phone_number\n' +
        'l:123,,ag:1,as:2,c:3,f:4,A,p:+8801712845679 / 01812845672 / 99',
    );
    expect(r.rows[0]).toMatchObject({
      metaLeadId: '123',
      touch: { adId: '1', adsetId: '2', campaignId: '3', formId: '4' },
      customFields: { phone_number: 'p:+8801712845679 / 01812845672 / 99' },
    });
    expect(r.rows[0]?.phones.map((p) => p.e164)).toEqual(['+8801712845679', '+8801812845672']);
  });

  it('refuses an id that a spreadsheet rounded', () => {
    const r = parse(
      'id,created_time,ad_id,adset_id,campaign_id,form_id,name,phone\n9.0E+15,,,,,,A,01712845679',
    );
    expect(r.rows[0]?.metaLeadId).toBeNull();
    expect(r.errors).toMatchObject([{ column: 'metaLeadId', severity: 'warning' }]);
  });

  it('keeps every unmapped column, renaming clashes and unsafe keys', () => {
    const r = parse('Name,Phone,SL,SL,__proto__,a.b,\nA,01712845679,1,2,3,4,5');
    expect(r.rows[0]?.customFields).toEqual({
      SL: '1',
      'SL (2)': '2',
      __proto___: '3',
      a_b: '4',
      'column 7': '5',
    });
  });

  it('applies the status table; an unmapped status becomes a tag and is kept', () => {
    const r = parse('name,phone,status\nA,01712845679,Visit!\nB,01812845672,ফোন ধরেনি', {
      statusMap: [{ value: 'visit', stage: 'site_visit_done' }],
    });
    expect(r.rows[0]).toMatchObject({ stage: 'site_visit_done', tags: [], customFields: {} });
    expect(r.rows[1]).toMatchObject({
      stage: null,
      tags: ['ফোন ধরেনি'],
      customFields: { status: 'ফোন ধরেনি' },
    });
  });

  it('suggests stages for common words and makes safe tags', () => {
    expect(suggestStage('সাইট ভিজিট')).toBe('site_visit_scheduled');
    expect(suggestStage(' Follow-Up ')).toBe('contacted');
    expect(suggestStage('something else')).toBeNull();
    expect(statusTag('ব্যস্ত, পরে কল দিবে')).toBe('ব্যস্ত পরে কল দিবে');
    expect(statusTag('!!!')).toBeNull();
    expect(statusTag('x'.repeat(50))).toHaveLength(30);
  });
});

describe('fixtures', () => {
  it('reads the 54-row Meta export (UTF-16, tabs, p: phones, -08:00 times) without editing', () => {
    const r = parse(fixture('meta-leads-export.csv'));
    expect(r).toMatchObject({
      fatal: null,
      meta: true,
      headerRow: 1,
      totalRows: 54,
      invalidRows: 1,
      invalidPhoneRows: 1,
    });
    expect(r.rows.filter((x) => x.isTest)).toHaveLength(1);
    expect(r.rows.filter((x) => !x.isTest)).toHaveLength(52);
    expect(r.rows[0]).toMatchObject({
      name: 'Fixture Person 1',
      metaLeadId: '9000000000000001',
      createdAt: '2026-12-13T09:15:00.000Z',
      touch: { campaignName: 'Sagufta Booking - Image', platform: 'fb', isOrganic: false },
    });
    expect(Object.keys(r.rows[0]?.customFields ?? {})).toEqual([
      'আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?',
      'আপনার_বাজেট_কত?',
      'lead_status',
    ]);
  });

  it('reads the Bangla list with a title row above the header without editing', () => {
    const r = parse(fixture('manual-list-bn.csv'));
    expect(r).toMatchObject({ fatal: null, meta: false, headerRow: 2, totalRows: 7 });
    expect(r.invalidPhoneRows).toBe(1);
    expect(r.rows).toHaveLength(6);
    expect(r.rows[2]?.phones.map((p) => p.e164)).toEqual(['+8801812100003', '+8801912100003']);
    expect(r.rows[3]?.notes).toEqual(['প্রথম লাইন\nদ্বিতীয় লাইন']);
    expect(r.rows[0]?.customFields).toEqual({ SL: '1', স্ট্যাটাস: 'সাইট ভিজিট' });
  });
});
