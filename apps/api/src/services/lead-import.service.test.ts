import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, LeadImportBodySchema, leadImportErrorsToCsv } from '@re-crm/shared';
import type { LeadImportInput, Role } from '@re-crm/shared';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadImportBatchModel } from '../models/lead-import-batch.model';
import { LeadModel } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { auditActions, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import {
  clearLeadData,
  initLeadModels,
  insertLead,
  makeActor,
  nextPhone,
} from '../test/lead-helpers';
import { getLeadImport, importLeads, listLeadImports } from './lead-import.service';

const MAPPING = { name: 'Name', phone: 'Phone', email: 'Email', budgetMax: 'Budget', tags: 'Tags' };
const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;

const csvOf = (rows: string[][], header = ['Name', 'Phone', 'Email', 'Budget', 'Tags']) =>
  [header, ...rows].map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\r\n');

const bodyOf = (csv: string, over: Partial<LeadImportInput> = {}) =>
  LeadImportBodySchema.parse({ csv, mapping: MAPPING, fileName: 'leads.csv', ...over });

const e164 = (local: string) => `+880${local.slice(1)}`;

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);
beforeEach(clearLeadData);

describe('a 5,000 row file with bad rows, duplicates and existing leads', () => {
  it('validates, dry-runs and imports with exact counts', async () => {
    const { actor, id: managerId } = await makeActor(['SALES_MANAGER']);
    const admin = await makeActor(['ADMIN']);
    const agents = await Promise.all([
      makeActor(['AGENT']),
      makeActor(['AGENT']),
      makeActor(['AGENT']),
    ]);

    // 3,600 new + 300 already in the CRM + 400 repeated inside the file + 700 with bad values.
    // Of the 700, the 350 with a bad name or phone are rejected; the 350 with only a bad email or
    // budget are imported, with that value kept as extra information.
    const fresh = Array.from({ length: 3600 }, () => nextPhone());
    const known = Array.from({ length: 300 }, () => nextPhone());
    for (const p of known) await insertLead({ phone: p });
    const rows: string[][] = [];
    fresh.forEach((p, i) =>
      rows.push([
        i % 50 === 0 ? XSS : i % 70 === 0 ? `=HYPERLINK("http://evil","x") ${i}` : `Lead ${i}`,
        p,
        i % 3 === 0 ? `lead${i}@example.com` : '',
        i % 5 === 0 ? '9,000,000' : '',
        i % 7 === 0 ? 'vip;hot' : '',
      ]),
    );
    known.forEach((p, i) => rows.push([`Known ${i}`, p, `known${i}@example.com`, '', '']));
    for (let i = 0; i < 400; i += 1) rows.push([`Again ${i}`, fresh[i * 5] as string, '', '', '']);
    for (let i = 0; i < 700; i += 1) {
      const kind = i % 4;
      rows.push([
        kind === 0 ? '' : `Bad ${i}`,
        kind === 1 ? '12' : nextPhone(),
        kind === 2 ? 'not-an-email' : '',
        kind === 3 ? 'lots' : '',
        '',
      ]);
    }
    expect(rows).toHaveLength(5000);
    // shuffle deterministically so bad rows and duplicates are spread through the file
    const shuffled = rows
      .map((r, i) => ({ r, k: (i * 2654435761) % 4294967296 }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.r);
    // a repeat must come after its first occurrence: keep the relative order of those pairs
    const csv = csvOf(
      shuffled
        .slice()
        .sort((a, b) => (a[0]?.startsWith('Again') ? 1 : 0) - (b[0]?.startsWith('Again') ? 1 : 0)),
    );

    const t0 = Date.now();
    const dry = await importLeads(actor, bodyOf(csv, { dryRun: true }), meta);
    expect(dry).toMatchObject({
      dryRun: true,
      batchId: null,
      status: 'dry_run',
      totalRows: 5000,
      created: 3950,
      merged: 700,
      skipped: 0,
      invalid: 350,
      invalidPhone: 175,
      warnings: 350,
      failed: 0,
    });
    expect(dry.errors.length).toBeGreaterThanOrEqual(700);
    expect(dry.errorsTruncated).toBe(false);
    expect(await LeadModel.countDocuments({})).toBe(300); // nothing was written
    expect(await LeadImportBatchModel.countDocuments({})).toBe(0);

    const real = await importLeads(
      actor,
      bodyOf(csv, { consent: { marketing: true, source: 'csv_import' } }),
      meta,
    );
    expect(real).toMatchObject({
      dryRun: false,
      status: 'completed',
      totalRows: 5000,
      created: 3950,
      merged: 700,
      skipped: 0,
      invalid: 350,
      failed: 0,
    });
    expect(real.batchId).toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(60_000);

    expect(await LeadModel.countDocuments({})).toBe(4250);
    const batchLeads = await LeadModel.find({ importBatchId: real.batchId }).lean();
    expect(batchLeads).toHaveLength(3950);
    expect(batchLeads.every((l) => l.source === 'import' && l.createdBy !== null)).toBe(true);
    expect(batchLeads.every((l) => l.consent.marketing && l.consent.source === 'csv_import')).toBe(
      true,
    );
    expect(await StageHistoryModel.countDocuments({ to: 'new' })).toBe(3950);
    expect(await LeadAttributionModel.countDocuments({})).toBe(3950 + 300);

    // 300 duplicates of stored leads + 400 of in-file rows, each noted as a duplicate
    const dupTotal = (
      await LeadModel.aggregate([{ $group: { _id: null, n: { $sum: '$duplicateCount' } } }])
    )[0]?.n;
    expect(dupTotal).toBe(700);

    // round robin over the three agents (one counter bump for the whole file)
    const owned = await LeadModel.aggregate<{ _id: unknown; n: number }>([
      { $match: { importBatchId: { $ne: null } } },
      { $group: { _id: '$ownerId', n: { $sum: 1 } } },
    ]);
    expect(owned).toHaveLength(3);
    expect(owned.map((o) => o.n).sort()).toEqual([1316, 1317, 1317]);
    expect(agents.map((a) => a.id).sort()).toEqual(owned.map((o) => String(o._id)).sort());

    // text fields are stored verbatim
    expect(await LeadModel.countDocuments({ name: XSS })).toBeGreaterThan(0);

    // one audit entry for the whole batch, none per lead
    expect(await auditActions({ action: 'lead.imported' })).toEqual(['lead.imported']);
    expect(await auditActions({ action: 'lead.created' })).toEqual([]);

    // importing the same file again changes nothing
    const again = await importLeads(actor, bodyOf(csv), meta);
    expect(again).toMatchObject({ created: 0, merged: 0, enriched: 0, skipped: 4650, failed: 0 });
    expect(await LeadModel.countDocuments({})).toBe(4250);

    // the batch record keeps the row errors; the report neutralises formulas
    const stored = await getLeadImport(actor, real.batchId as string);
    expect(stored.errors.length).toBe(real.errors.length);
    const report = leadImportErrorsToCsv(stored.errors);
    expect(report.split('\r\n').length).toBeGreaterThan(700);
    expect(report).toContain('"INVALID_PHONE"');
    void managerId;
    void admin;
  }, 120_000);
});

describe('options', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => [`N${i}`, nextPhone(), '', '', '']);

  it('skip mode leaves duplicates alone', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const phone = nextPhone();
    const existing = await insertLead({ phone, name: 'Old Name' });
    const [a, b] = [nextPhone(), nextPhone()];
    const csv = csvOf([
      ['New Name', phone, 'x@example.com', '', ''],
      ['A', a, '', '', ''],
      ['B', b, '', '', ''],
      ['Dup of A', a, '', '', ''],
    ]);
    const r = await importLeads(actor, bodyOf(csv, { duplicates: 'skip' }), meta);
    expect(r).toMatchObject({ created: 2, merged: 0, skipped: 2, invalid: 0 });
    const after = await LeadModel.findById(existing._id);
    expect(after?.emails).toEqual([]);
    expect(after?.duplicateCount).toBe(0);
  });

  it('merge mode fills gaps, never overwrites, and adds a touchpoint and a note', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const phone = nextPhone();
    const existing = await insertLead({ phone, name: 'Old Name' });
    const csv = csvOf([['New Name', phone, 'x@example.com', '5,000,000', 'hot']]);
    const r = await importLeads(actor, bodyOf(csv), meta);
    expect(r).toMatchObject({ created: 0, merged: 1 });
    const after = await LeadModel.findById(existing._id);
    expect(after).toMatchObject({ name: 'Old Name', budgetMax: 5_000_000, duplicateCount: 1 });
    expect(after?.emails).toEqual(['x@example.com']);
    expect(after?.tags).toContain('hot');
    expect(
      (await LeadAttributionModel.findOne({ leadId: existing._id }))?.touchpoints,
    ).toHaveLength(1);
  });

  it('records no consent unless the importer states it', async () => {
    const { actor } = await makeActor(['ADMIN']);
    await importLeads(actor, bodyOf(csvOf(rows(2))), meta);
    const leads = await LeadModel.find({}).lean();
    expect(
      leads.every(
        (l) => !l.consent.marketing && !l.consent.whatsapp && l.consent.timestamp === null,
      ),
    ).toBe(true);
  });

  it('assigns one named owner, or nobody when auto-assign is off', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const agent = await makeActor(['AGENT']);
    await importLeads(actor, bodyOf(csvOf(rows(3)), { ownerId: agent.id }), meta);
    expect((await LeadModel.find({}).lean()).every((l) => String(l.ownerId) === agent.id)).toBe(
      true,
    );
    await clearLeadData();
    const admin2 = await makeActor(['ADMIN']);
    await makeActor(['AGENT']);
    await importLeads(admin2.actor, bodyOf(csvOf(rows(3)), { autoAssign: false }), meta);
    expect((await LeadModel.find({}).lean()).every((l) => l.ownerId === null)).toBe(true);
  });

  it('refuses an owner who cannot take leads, and an unknown project', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const viewer = await makeActor(['VIEWER']);
    await expect(
      importLeads(actor, bodyOf(csvOf(rows(1)), { ownerId: viewer.id }), meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_ASSIGNEE });
    await expect(
      importLeads(actor, bodyOf(csvOf(rows(1)), { projectId: 'a'.repeat(24) }), meta),
    ).rejects.toMatchObject({ status: 422 });
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('stores markup in free-text columns as text, and keeps a bad tag as extra information', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const tag = '<img src=x onerror=alert(1)>';
    const headers = [`Name ${tag}`, 'Phone', 'Detail', 'Place', 'Tags'];
    const csv = csvOf(
      [
        [XSS, nextPhone(), XSS, XSS, ''],
        ['Bad tag', nextPhone(), '', '', tag],
      ],
      headers,
    );
    const r = await importLeads(
      actor,
      LeadImportBodySchema.parse({
        csv,
        fileName: `${tag}.csv`,
        mapping: {
          name: headers[0],
          phone: 'Phone',
          sourceDetail: 'Detail',
          locationPreference: 'Place',
          tags: 'Tags',
        },
      }),
      meta,
    );
    expect(r).toMatchObject({ created: 2, invalid: 0, warnings: 1, fileName: `${tag}.csv` });
    expect(r.errors).toEqual([
      expect.objectContaining({ row: 3, column: 'tags', severity: 'warning' }),
    ]);
    const bad = await LeadModel.findOne({ name: 'Bad tag' });
    expect(bad?.tags).toEqual([]);
    expect(bad?.customFields).toEqual({ Tags: tag });
    expect(await LeadModel.findOne({})).toMatchObject({
      name: XSS,
      sourceDetail: XSS,
      locationPreference: XSS,
    });
  });

  it('accepts the other mapped fields', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const csv =
      'Full Name,Mobile,Alt,Place,Size,Why,When,Pay\r\nRahim,' +
      nextPhone() +
      ',' +
      nextPhone() +
      ',Uttara,1200,Own use,within 3 months,bank loan';
    const r = await importLeads(
      actor,
      LeadImportBodySchema.parse({
        csv,
        mapping: {
          name: 'Full Name',
          phone: 'Mobile',
          phone2: 'Alt',
          locationPreference: 'Place',
          flatSize: 'Size',
          purpose: 'Why',
          timeline: 'When',
          paymentMode: 'Pay',
        },
        source: 'partner',
      }),
      meta,
    );
    expect(r.created).toBe(1);
    expect(await LeadModel.findOne({})).toMatchObject({
      source: 'partner',
      locationPreference: 'Uttara',
      flatSize: 1200,
      purpose: 'own_use',
      timeline: 'within_3_months',
      paymentMode: 'bank_loan',
    });
    expect((await LeadModel.findOne({}))?.phones).toHaveLength(2);
  });
});

describe('file problems', () => {
  it.each([
    ['an empty file', '', 'EMPTY_FILE'],
    ['only a header', 'Name,Phone,Email,Budget,Tags', 'NO_ROWS'],
    ['a missing mapped column', 'Name,Mobile\r\nA,01712845679', 'COLUMN_NOT_FOUND'],
    ['an unterminated quote', 'Name,Phone,Email,Budget,Tags\r\n"A,1,,,', 'MALFORMED_CSV'],
  ])('rejects %s and writes nothing', async (_n, csv, reason) => {
    const { actor } = await makeActor(['ADMIN']);
    await expect(importLeads(actor, bodyOf(csv || ' '), meta)).rejects.toMatchObject({
      code: ERROR_CODES.IMPORT_FILE_INVALID,
      details: { reason: csv === '' ? 'EMPTY_FILE' : reason },
    });
    expect(await LeadImportBatchModel.countDocuments({})).toBe(0);
  });

  it('refuses a file with more rows than IMPORT_MAX_ROWS', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const csv = csvOf(Array.from({ length: 5001 }, (_, i) => [`N${i}`, '01712845679', '', '', '']));
    await expect(importLeads(actor, bodyOf(csv), meta)).rejects.toMatchObject({
      details: { reason: 'TOO_MANY_ROWS' },
    });
  });
});

describe('races', () => {
  it('two imports of the same file at the same time create each lead once', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const csv = csvOf(Array.from({ length: 900 }, (_, i) => [`N${i}`, nextPhone(), '', '', '']));
    const [a, b] = await Promise.all([
      importLeads(actor, bodyOf(csv), meta),
      importLeads(actor, bodyOf(csv), meta),
    ]);
    expect(await LeadModel.countDocuments({})).toBe(900);
    expect(a.created + b.created).toBe(900);
    expect(a.failed + b.failed).toBe(0);
    // whichever came second found every row already imported
    expect(a.skipped + b.skipped).toBe(900);
    expect(a.merged + b.merged).toBe(0);
  }, 120_000);
});

describe('permissions and history', () => {
  it.each<[Role, boolean]>([
    ['ADMIN', true],
    ['SALES_MANAGER', true],
    ['MARKETING', false],
    ['AGENT', false],
    ['PARTNER', false],
    ['VIEWER', false],
  ])('%s may import: %s', async (role, allowed) => {
    const { actor } = await makeActor([role]);
    const csv = csvOf([['A B', nextPhone(), '', '', '']]);
    const call = importLeads(actor, bodyOf(csv), meta);
    if (allowed) await expect(call).resolves.toMatchObject({ created: 1 });
    else {
      await expect(call).rejects.toMatchObject({ status: 403 });
      await expect(listLeadImports(actor, new URLSearchParams())).rejects.toMatchObject({
        status: 403,
      });
      expect(await LeadModel.countDocuments({})).toBe(0);
    }
  });

  it('lists and reads batches, newest first', async () => {
    const { actor } = await makeActor(['ADMIN']);
    for (let i = 0; i < 3; i += 1)
      await importLeads(
        actor,
        bodyOf(csvOf([[`N${i}`, nextPhone(), '', '', '']]), { fileName: `f${i}.csv` }),
        meta,
      );
    const list = await listLeadImports(actor, new URLSearchParams('pageSize=2'));
    expect(list.total).toBe(3);
    expect(list.items.map((i) => i.fileName)).toEqual(['f2.csv', 'f1.csv']);
    await expect(getLeadImport(actor, 'd'.repeat(24))).rejects.toMatchObject({ status: 404 });
  });

  it('only a manager who may assign can name an owner', async () => {
    const team = new Types.ObjectId();
    const agent = await makeActor(['AGENT'], team);
    const sm = await makeActor(['SALES_MANAGER'], team);
    const csv = csvOf([['A B', nextPhone(), '', '', '']]);
    await expect(
      importLeads(agent.actor, bodyOf(csv, { ownerId: agent.id }), meta),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      importLeads(sm.actor, bodyOf(csv, { ownerId: agent.id }), meta),
    ).resolves.toMatchObject({ created: 1 });
  });
});

describe('formula injection', () => {
  it('stores a formula as text and the error report prefixes it', async () => {
    const { actor } = await makeActor(['ADMIN']);
    const csv = csvOf([
      ['=1+1', nextPhone(), '', '', ''],
      ['ok', '=2+2', '', '', ''],
    ]);
    const r = await importLeads(actor, bodyOf(csv), meta);
    expect(r).toMatchObject({ created: 1, invalid: 1 });
    expect((await LeadModel.findOne({}))?.name).toBe('=1+1');
    expect(leadImportErrorsToCsv(r.errors)).toContain(`"'=2+2"`);
    expect(e164('01712845679')).toBe('+8801712845679');
  });
});
