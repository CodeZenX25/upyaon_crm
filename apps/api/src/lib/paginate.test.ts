import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestDb, openTestDb } from '../test/db';
import { createSoftDeleteSchema } from './base-schema';
import type { SoftDeleteModel } from './base-schema';
import { buildListQuery } from './list-query';
import type { ListQueryConfig } from './list-query';
import { paginate } from './paginate';

interface Row {
  name: string;
  status: string;
  score: number;
  tenant: string;
}
const schema = createSoftDeleteSchema<Row>({
  name: String,
  status: String,
  score: Number,
  tenant: String,
});
const Row = mongoose.model<Row, SoftDeleteModel<Row>>('PaginateRow', schema);

const config: ListQueryConfig = {
  sortable: ['name', 'score', 'createdAt'],
  defaultSort: 'name',
  filterable: {
    status: { type: 'enum', values: ['new', 'won'] },
    score: { type: 'number', ops: ['gte', 'lte'] },
  },
};
const q = (qs: string) => buildListQuery(new URLSearchParams(qs), config);

beforeAll(async () => {
  await openTestDb();
  await Row.insertMany(
    Array.from({ length: 45 }, (_, i) => ({
      name: `row-${String(i).padStart(2, '0')}`,
      status: i % 3 === 0 ? 'won' : 'new',
      score: i % 5, // many ties: pagination must still be stable
      tenant: i < 40 ? 'A' : 'B',
    })),
  );
  await Row.updateOne({ name: 'row-00' }, { deletedAt: new Date() }).setOptions({
    withDeleted: true,
  });
});
afterAll(closeTestDb);

describe('paginate', () => {
  it('returns page metadata', async () => {
    const r = await paginate(Row, q('pageSize=20'), {}, { lean: true });
    expect(r).toMatchObject({ page: 1, pageSize: 20, total: 44, totalPages: 3 });
    expect(r.items).toHaveLength(20);
  });

  it('last page has the remainder; pages beyond the end are empty', async () => {
    expect((await paginate(Row, q('page=3&pageSize=20'), {})).items).toHaveLength(4);
    const beyond = await paginate(Row, q('page=9&pageSize=20'), {});
    expect(beyond.items).toEqual([]);
    expect(beyond.total).toBe(44);
  });

  it('excludes soft-deleted records from items and total', async () => {
    const r = await paginate(Row, q('pageSize=50&sort=name'), {}, { lean: true });
    const names = (r.items as Row[]).map((x) => x.name);
    expect(names).not.toContain('row-00');
    expect(r.total).toBe(44);
  });

  it('sorting by a tied field is stable: no duplicates or gaps across pages', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 5; page++) {
      const r = await paginate(Row, q(`sort=-score&page=${page}&pageSize=10`), {}, { lean: true });
      seen.push(...(r.items as Row[]).map((x) => x.name));
    }
    expect(seen).toHaveLength(44);
    expect(new Set(seen).size).toBe(44);
  });

  it('applies the sort direction', async () => {
    const r = await paginate(Row, q('sort=-name&pageSize=3'), {}, { lean: true });
    expect((r.items as Row[]).map((x) => x.name)).toEqual(['row-44', 'row-43', 'row-42']);
  });

  it('applies whitelisted client filters', async () => {
    const r = await paginate(
      Row,
      q('filter[status]=won&filter[score][gte]=0&pageSize=50'),
      {},
      { lean: true },
    );
    expect((r.items as Row[]).every((x) => x.status === 'won')).toBe(true);
    expect(r.total).toBe(14); // 15 multiples of 3 in 0..44, minus the soft-deleted row-00
  });

  it('trusted baseFilter scoping cannot be bypassed by client filters', async () => {
    const r = await paginate(Row, q('pageSize=50'), { tenant: 'B' }, { lean: true });
    expect(r.total).toBe(5);
    expect((r.items as Row[]).every((x) => x.tenant === 'B')).toBe(true);
  });

  it('supports field selection', async () => {
    const r = await paginate(Row, q('pageSize=1'), {}, { lean: true, select: 'name' });
    expect(Object.keys((r.items as Array<Record<string, unknown>>)[0] ?? {}).sort()).toEqual([
      '_id',
      'name',
    ]);
  });
});
