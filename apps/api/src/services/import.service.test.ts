import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, UNIT_CSV_TEMPLATE } from '@re-crm/shared';
import type { ImportResult, Role } from '@re-crm/shared';
import { resetConfigCache } from '../config';
import { toAppError } from '../lib/error-mapper';
import { UnitModel } from '../models/unit.model';
import { actorOf, auditActions, makeUser, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import {
  clearInventoryData,
  codeOf,
  initInventoryModels,
  makeBlock,
  makeProject,
  makeUnit,
} from '../test/inventory-helpers';
import { importUnits } from './import.service';

beforeAll(async () => {
  await openTestDb();
  await initInventoryModels();
});
afterAll(closeTestDb);
beforeEach(clearInventoryData);

const actorWith = async (role: Role) => actorOf(await makeUser({ roles: [role] }));
const HEADER = 'unitNo,block,unitType,floor,sizeSqft,bedrooms,facing,price';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');
const row = (n: number | string, extra = ',,,1,900,2,,5000000') => `U-${n}${extra}`;

async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    return toAppError(err).appError;
  }
  throw new Error('expected a failure');
}

describe('import: happy path and modes', () => {
  it('imports valid rows with block lookup, defaults and normalisation, and audits once', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const block = await makeBlock(project._id, 'Block A');
    const text = csv(
      'A-101,block a,penthouse,12,"1,250.5",4,north east,"8,500,000"',
      'A-102,,,1,900,2,,5000000',
    );

    const result = await importUnits(admin, String(project._id), text, { dryRun: false }, meta);

    expect(result).toMatchObject({
      dryRun: false,
      totalRows: 2,
      validRows: 2,
      invalidRows: 0,
      created: 2,
      errors: [],
    });
    const units = await UnitModel.find({ projectId: project._id }).sort({ unitNo: 1 });
    expect(units[0]).toMatchObject({
      unitNo: 'A-101',
      unitNoKey: 'A-101',
      unitType: 'PENTHOUSE',
      facing: 'NE',
      price: 8_500_000,
      sizeSqft: 1250.5,
      status: 'AVAILABLE',
    });
    expect(String(units[0]?.blockId)).toBe(String(block._id));
    expect(units[1]).toMatchObject({ unitType: 'APARTMENT', blockId: null });
    expect(await auditActions({ action: 'unit.imported' })).toHaveLength(1);
  });

  it('a dry run validates and reports but writes nothing (and does not audit)', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv(row(1), row(2, ',,,x,900,2,,5000000')),
      { dryRun: true },
      meta,
    );
    expect(result).toMatchObject({ dryRun: true, validRows: 1, invalidRows: 1, created: 0 });
    expect(await UnitModel.countDocuments({})).toBe(0);
    expect(await auditActions({ action: 'unit.imported' })).toEqual([]);
  });

  it('the bundled template imports cleanly', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    await makeBlock(project._id, 'Block A');
    const result = await importUnits(
      admin,
      String(project._id),
      UNIT_CSV_TEMPLATE,
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ created: 2, invalidRows: 0 });
  });

  it('imports the valid rows and reports the bad ones with true row numbers', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv(row(1), row(2, ',,,abc,900,2,,5000000'), row(3), row(4, ',,,1,900,2,,12.5')),
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ totalRows: 4, validRows: 2, invalidRows: 2, created: 2 });
    expect(result.errors.map((e) => [e.row, e.column, e.code])).toEqual([
      [3, 'floor', 'INVALID_NUMBER'],
      [5, 'price', 'INVALID_INTEGER'],
    ]);
    expect((await UnitModel.find({})).map((u) => u.unitNo).sort()).toEqual(['U-1', 'U-3']);
  });

  it('with only invalid rows nothing is written and no audit entry is made', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv(row(1, ',,,x,900,2,,5000000')),
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ created: 0, validRows: 0, invalidRows: 1 });
    expect(await auditActions({ action: 'unit.imported' })).toEqual([]);
  });
});

describe('import: file level rejections (422 IMPORT_FILE_INVALID)', () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ['empty file', '', { reason: 'EMPTY_FILE' }],
    ['whitespace only', '  \n \r\n', { reason: 'EMPTY_FILE' }],
    ['only a header', HEADER, { reason: 'NO_ROWS' }],
    ['header and blank lines', `${HEADER}\n\n\n`, { reason: 'NO_ROWS' }],
    ['missing columns', 'unitNo,price\nA1,100', { reason: 'MISSING_COLUMNS' }],
    [
      'duplicate columns',
      'unitNo,unitNo,floor,sizeSqft,bedrooms,price\nA,B,1,1,1,1',
      { reason: 'DUPLICATE_COLUMNS' },
    ],
    ['unterminated quote', csv('A1,,,1,900,2,,"5000000'), { reason: 'UNTERMINATED_QUOTE' }],
    ['binary garbage', '\u0000\u0001\u0002\n\u0003', { reason: 'MISSING_COLUMNS' }],
  ];
  it.each(cases)('%s', async (_name, text, details) => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const err = await failure(() =>
      importUnits(admin, String(project._id), text, { dryRun: false }, meta),
    );
    expect(err.status).toBe(422);
    expect(err.code).toBe(ERROR_CODES.IMPORT_FILE_INVALID);
    expect(err.details).toMatchObject(details);
    expect(await UnitModel.countDocuments({})).toBe(0);
  });

  it('names the missing columns', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const err = await failure(() =>
      importUnits(admin, String(project._id), 'unitNo,price\nA1,100', { dryRun: true }, meta),
    );
    expect(err.details).toEqual({
      reason: 'MISSING_COLUMNS',
      columns: ['floor', 'sizeSqft', 'bedrooms'],
    });
  });
});

describe('import: row limit', () => {
  it('a file over IMPORT_MAX_ROWS is rejected as a whole', async () => {
    process.env.IMPORT_MAX_ROWS = '50';
    resetConfigCache();
    try {
      const admin = await actorWith('ADMIN');
      const project = await makeProject();
      const rows = Array.from({ length: 51 }, (_, i) => row(i));
      const err = await failure(() =>
        importUnits(admin, String(project._id), csv(...rows), { dryRun: false }, meta),
      );
      expect(err.details).toMatchObject({ reason: 'TOO_MANY_ROWS' });
      expect(await UnitModel.countDocuments({})).toBe(0);
      // exactly at the limit is fine
      const ok = await importUnits(
        admin,
        String(project._id),
        csv(...rows.slice(0, 50)),
        { dryRun: false },
        meta,
      );
      expect(ok.created).toBe(50);
    } finally {
      delete process.env.IMPORT_MAX_ROWS;
      resetConfigCache();
    }
  });

  it('a large valid file (3000 rows) imports in one go', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const rows = Array.from({ length: 3000 }, (_, i) => row(i));
    const result = await importUnits(
      admin,
      String(project._id),
      csv(...rows),
      { dryRun: false },
      meta,
    );
    expect(result.created).toBe(3000);
    expect(await UnitModel.countDocuments({ projectId: project._id })).toBe(3000);
  });

  it('thousands of bad rows: error list is capped but counts are exact', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const rows = Array.from({ length: 2500 }, (_, i) => row(i, ',,,x,900,2,,5000000'));
    const result: ImportResult = await importUnits(
      admin,
      String(project._id),
      csv(...rows),
      { dryRun: true },
      meta,
    );
    expect(result.invalidRows).toBe(2500);
    expect(result.errors).toHaveLength(2000);
    expect(result.errorsTruncated).toBe(true);
  });
});

describe('import: duplicates', () => {
  it('duplicates inside the file (case-insensitive): first wins, later copies reported', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv('A-1,,,1,900,2,,100', 'a-1,,,2,900,2,,200', 'A-2,,,1,900,2,,100'),
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ created: 2, invalidRows: 1 });
    expect(result.errors).toEqual([
      { row: 3, column: 'unitNo', code: 'DUPLICATE_IN_FILE', value: 'a-1' },
    ]);
    expect((await UnitModel.findOne({ unitNoKey: 'A-1' }))?.price).toBe(100);
  });

  it('units that already exist in the project are reported, other projects are unaffected', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const other = await makeProject();
    await makeUnit(project._id, { unitNo: 'A-1' });
    await makeUnit(other._id, { unitNo: 'B-1' });
    const result = await importUnits(
      admin,
      String(project._id),
      csv('a-1,,,1,900,2,,100', 'B-1,,,1,900,2,,100'),
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ created: 1, invalidRows: 1 });
    expect(result.errors[0]).toMatchObject({ code: 'DUPLICATE_EXISTING', row: 2 });
  });

  it('importing the same file twice: the second run creates nothing and reports every row', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const text = csv(row(1), row(2), row(3));
    expect(
      (await importUnits(admin, String(project._id), text, { dryRun: false }, meta)).created,
    ).toBe(3);
    const again = await importUnits(admin, String(project._id), text, { dryRun: false }, meta);
    expect(again).toMatchObject({ created: 0, invalidRows: 3 });
    expect(again.errors.every((e) => e.code === 'DUPLICATE_EXISTING')).toBe(true);
    expect(await UnitModel.countDocuments({})).toBe(3);
  });

  it('two imports of the same units at the same time: one wins, the other rolls back whole', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const text = csv(...Array.from({ length: 40 }, (_, i) => row(i)));
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        codeOf(() => importUnits(admin, String(project._id), text, { dryRun: false }, meta)),
      ),
    );
    expect(outcomes.filter((c) => c === 'OK')).toHaveLength(1);
    expect(outcomes.filter((c) => c === ERROR_CODES.DUPLICATE_KEY)).toHaveLength(1);
    expect(await UnitModel.countDocuments({ projectId: project._id })).toBe(40); // never 80, never partial
    expect(await auditActions({ action: 'unit.imported' })).toHaveLength(1);
  });
});

describe('import: bad numbers and values', () => {
  const bad: Array<[string, string, string]> = [
    ['hex', ',,,1,0x1F,2,,100', 'INVALID_NUMBER'],
    ['scientific', ',,,1,1e3,2,,100', 'INVALID_NUMBER'],
    ['text', ',,,1,big,2,,100', 'INVALID_NUMBER'],
    ['Infinity', ',,,1,Infinity,2,,100', 'INVALID_NUMBER'],
    ['negative bedrooms', ',,,1,900,-2,,100', 'OUT_OF_RANGE'],
    ['fractional bedrooms', ',,,1,900,2.5,,100', 'INVALID_INTEGER'],
    ['floor too high', ',,,999,900,2,,100', 'OUT_OF_RANGE'],
    ['zero price', ',,,1,900,2,,0', 'OUT_OF_RANGE'],
  ];
  it.each(bad)('%s is rejected row by row', async (_name, tail, code) => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const text = csv(`U-1${tail}`);
    const result = await importUnits(admin, String(project._id), text, { dryRun: false }, meta);
    expect(result.created).toBe(0);
    expect(result.errors[0]?.code).toBe(code);
  });

  it('an unknown block name is a row error, not a silent null', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv('U-1,Nope,,1,900,2,,100'),
      { dryRun: false },
      meta,
    );
    expect(result.errors[0]).toMatchObject({ column: 'block', code: 'UNKNOWN_BLOCK' });
    expect(result.created).toBe(0);
  });

  it('handles Windows line endings, a BOM and quoted fields', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const text = `\uFEFF${HEADER}\r\n"A 1",,,1,900,2,,"5,000,000"\r\n"A 2",,,2,900,2,,6000000\r\n`;
    const result = await importUnits(admin, String(project._id), text, { dryRun: false }, meta);
    expect(result.created).toBe(2);
  });

  it('formula-looking and markup cells never reach the database', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const result = await importUnits(
      admin,
      String(project._id),
      csv('=cmd|calc,,,1,900,2,,100', '<script>,,,1,900,2,,100'),
      { dryRun: false },
      meta,
    );
    expect(result).toMatchObject({ created: 0, invalidRows: 2 });
    expect(result.errors.every((e) => e.code === 'INVALID_FORMAT')).toBe(true);
  });
});

describe('import: access', () => {
  it.each(['SALES_MANAGER', 'AGENT', 'PARTNER', 'VIEWER'] as const)(
    '%s is forbidden',
    async (role) => {
      const actor = await actorWith(role);
      const project = await makeProject();
      expect(
        await codeOf(() =>
          importUnits(actor, String(project._id), csv(row(1)), { dryRun: true }, meta),
        ),
      ).toBe(ERROR_CODES.FORBIDDEN);
    },
  );
  it('MARKETING may import; an unknown project is 404', async () => {
    const marketing = await actorWith('MARKETING');
    const project = await makeProject();
    expect(
      await codeOf(() =>
        importUnits(marketing, String(project._id), csv(row(1)), { dryRun: false }, meta),
      ),
    ).toBe('OK');
    expect(
      await codeOf(() =>
        importUnits(marketing, String(new Types.ObjectId()), csv(row(1)), { dryRun: false }, meta),
      ),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });
});
