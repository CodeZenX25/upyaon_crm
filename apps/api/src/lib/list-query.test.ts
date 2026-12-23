import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { buildListQuery } from './list-query';
import type { ListQueryConfig } from './list-query';
import { BadRequestError, ValidationError } from './errors';

const config: ListQueryConfig = {
  sortable: ['createdAt', 'name', 'score'],
  defaultSort: '-createdAt',
  filterable: {
    status: { type: 'enum', values: ['new', 'won', 'lost'] },
    score: { type: 'number', ops: ['eq', 'gte', 'lte', 'gt', 'lt'] },
    createdAt: { type: 'date', ops: ['gte', 'lte'] },
    owner: { type: 'objectId' },
    active: { type: 'boolean' },
    name: { type: 'string' },
  },
  maxPageSize: 50,
};
const q = (qs: string) => buildListQuery(new URLSearchParams(qs), config);

describe('buildListQuery: pagination and sort', () => {
  it('applies defaults', () => {
    const r = q('');
    expect(r).toMatchObject({ page: 1, pageSize: 20, skip: 0, limit: 20, filter: {} });
    expect(r.sort).toEqual({ createdAt: -1, _id: -1 });
  });

  it('computes skip/limit', () => {
    expect(q('page=3&pageSize=10')).toMatchObject({ page: 3, pageSize: 10, skip: 20, limit: 10 });
  });

  it('parses multi-field sort with directions and a stable _id tie-breaker', () => {
    expect(q('sort=-score,name').sort).toEqual({ score: -1, name: 1, _id: -1 });
    expect(q('sort=name').sort).toEqual({ name: 1, _id: 1 });
  });

  it('ignores duplicate sort fields', () => {
    expect(q('sort=name,-name').sort).toEqual({ name: 1, _id: 1 });
  });

  it.each([
    'page=0',
    'page=-1',
    'page=abc',
    'pageSize=0',
    'pageSize=101',
    'pageSize=51',
    'page=1.5',
  ])('rejects %s with 422', (qs) => {
    expect(() => q(qs)).toThrow(ValidationError);
  });

  it('rejects sorting by a non-whitelisted field', () => {
    expect(() => q('sort=password')).toThrow(ValidationError);
    expect(() => q('sort=name,-secret')).toThrow(ValidationError);
  });

  it('rejects operator-like sort fields as injection (400)', () => {
    expect(() => q('sort=$natural')).toThrow(BadRequestError);
    expect(() => q('sort=a.b')).toThrow(BadRequestError);
  });
});

describe('buildListQuery: filters', () => {
  it('eq on enum / string / boolean / objectId', () => {
    const id = new Types.ObjectId().toHexString();
    const r = q(`filter[status]=new&filter[name]=Rahim&filter[active]=true&filter[owner]=${id}`);
    expect(r.filter.status).toBe('new');
    expect(r.filter.name).toBe('Rahim');
    expect(r.filter.active).toBe(true);
    expect(r.filter.owner).toEqual(new Types.ObjectId(id));
  });

  it('comma list and explicit [in] become $in', () => {
    expect(q('filter[status]=new,won').filter.status).toEqual({ $in: ['new', 'won'] });
    expect(q('filter[status][in]=lost').filter.status).toEqual({ $in: ['lost'] });
  });

  it('repeated params become $in too', () => {
    expect(q('filter[status][in]=new&filter[status][in]=won').filter.status).toEqual({
      $in: ['new', 'won'],
    });
  });

  it('range operators merge on the same field and coerce types', () => {
    const r = q('filter[score][gte]=10&filter[score][lt]=20&filter[createdAt][gte]=2026-01-01');
    expect(r.filter.score).toEqual({ $gte: 10, $lt: 20 });
    expect(r.filter.createdAt).toEqual({ $gte: new Date('2026-01-01') });
  });

  it('rejects fields that are not whitelisted', () => {
    expect(() => q('filter[passwordHash]=x')).toThrow(ValidationError);
    expect(() => q('filter[role]=admin')).toThrow(ValidationError);
  });

  it('rejects operators the field does not allow', () => {
    expect(() => q('filter[name][gt]=a')).toThrow(ValidationError);
    expect(() => q('filter[createdAt]=2026-01-01')).toThrow(ValidationError); // eq not allowed
    expect(() => q('filter[status][gte]=new')).toThrow(ValidationError);
  });

  it.each([
    'filter[status]=bogus',
    'filter[score]=abc',
    'filter[score]=',
    'filter[active]=yes',
    'filter[owner]=not-an-id',
    'filter[createdAt][gte]=not-a-date',
    'filter[status]=',
  ])('rejects invalid value: %s', (qs) => {
    expect(() => q(qs)).toThrow(ValidationError);
  });

  it('rejects too many list values', () => {
    const many = Array.from({ length: 60 }, (_, i) => `v${i}`).join(',');
    expect(() => q(`filter[name][in]=${many}`)).toThrow(ValidationError);
    try {
      q(`filter[name][in]=${many}`);
    } catch (e) {
      expect(JSON.stringify((e as ValidationError).details)).toContain('at most');
    }
  });

  it('rejects unknown query parameters', () => {
    expect(() => q('foo=bar')).toThrow(ValidationError);
    expect(() => q('filter=bar')).toThrow(ValidationError);
    expect(() => q('filter[status][in][x]=new')).toThrow(ValidationError);
  });

  it.each([
    'filter[$ne]=x',
    'filter[status][$ne]=new',
    'filter[status][$in]=new',
    'filter[name][$regex]=.*',
    'filter[a.b]=1',
    'filter[__proto__]=1',
    'filter[constructor]=1',
  ])('treats %s as injection (400)', (qs) => {
    expect(() => q(qs)).toThrow(BadRequestError);
  });

  it('never lets client input become a Mongo operator or field name', () => {
    const r = q('filter[status]=new&filter[score][gte]=1');
    const keys = JSON.stringify(Object.keys(r.filter));
    expect(keys).not.toContain('$');
  });
});
