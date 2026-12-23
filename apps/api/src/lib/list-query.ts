import { Types } from 'mongoose';
import { PaginationParamsSchema } from '@re-crm/shared';
import { ValidationError } from './errors';
import { assertSafeKey } from './sanitize';
import { searchParamsToObject } from './validation';

export type FilterOp = 'eq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte';

export type FilterFieldSpec =
  | { type: 'string' | 'number' | 'date' | 'boolean' | 'objectId'; ops?: readonly FilterOp[] }
  | { type: 'enum'; values: readonly string[]; ops?: readonly FilterOp[] };

export interface ListQueryConfig {
  /** Fields clients may sort by. Anything else is rejected with 422. */
  sortable: readonly string[];
  /** Fields clients may filter by, and how. Anything else is rejected with 422. */
  filterable: Readonly<Record<string, FilterFieldSpec>>;
  /** Used when `sort` is absent. Example: '-createdAt'. */
  defaultSort?: string;
  maxPageSize?: number;
}

export interface ListQuery {
  filter: Record<string, unknown>;
  sort: Record<string, 1 | -1>;
  page: number;
  pageSize: number;
  skip: number;
  limit: number;
}

const MAX_IN_VALUES = 50;
const RANGE_OPS: readonly FilterOp[] = ['gt', 'gte', 'lt', 'lte'];
const DEFAULT_OPS: readonly FilterOp[] = ['eq', 'in'];

function issue(path: string, message: string): never {
  throw new ValidationError('Invalid list query', { details: [{ path, message }] });
}

function coerce(spec: FilterFieldSpec, raw: string, path: string): unknown {
  switch (spec.type) {
    case 'string':
      if (raw.length > 200) issue(path, 'too long');
      return raw;
    case 'number': {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n)) issue(path, 'must be a number');
      return n;
    }
    case 'boolean':
      if (raw !== 'true' && raw !== 'false') issue(path, 'must be true or false');
      return raw === 'true';
    case 'date': {
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) issue(path, 'must be an ISO date');
      return d;
    }
    case 'objectId':
      if (!Types.ObjectId.isValid(raw) || raw.length !== 24) issue(path, 'must be a valid id');
      return new Types.ObjectId(raw);
    case 'enum':
      if (!spec.values.includes(raw)) issue(path, `must be one of: ${spec.values.join(', ')}`);
      return raw;
  }
}

/**
 * Parse `?page=&pageSize=&sort=-createdAt,name&filter[status]=new,won&filter[createdAt][gte]=...`
 * into a safe Mongo filter / sort / skip / limit. Only whitelisted fields and operators work;
 * client input never becomes a Mongo operator or field name.
 */
export function buildListQuery(params: URLSearchParams, config: ListQueryConfig): ListQuery {
  const flat = searchParamsToObject(params); // also rejects `$` / dotted keys
  const maxPageSize = config.maxPageSize ?? 100;

  const base = PaginationParamsSchema.safeParse({
    page: flat.page,
    pageSize: flat.pageSize,
    sort: typeof flat.sort === 'string' ? flat.sort : undefined,
  });
  if (!base.success) {
    throw new ValidationError('Invalid list query', {
      details: base.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const { page, pageSize, sort: sortParam } = base.data;
  if (pageSize > maxPageSize) issue('pageSize', `must be at most ${maxPageSize}`);

  // --- sort -------------------------------------------------------------
  const sort: Record<string, 1 | -1> = {};
  const sortSpec = sortParam ?? config.defaultSort ?? '';
  for (const part of sortSpec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const dir = part.startsWith('-') ? -1 : 1;
    const field = part.replace(/^[-+]/, '');
    assertSafeKey(field);
    if (!config.sortable.includes(field)) issue('sort', `"${field}" is not sortable`);
    if (!(field in sort)) sort[field] = dir;
  }
  sort._id = sort._id ?? Object.values(sort)[0] ?? -1; // stable pagination tie-breaker

  // --- filters ----------------------------------------------------------
  const filter: Record<string, unknown> = {};
  for (const key of Object.keys(flat)) {
    if (key === 'page' || key === 'pageSize' || key === 'sort') continue;
    const match = /^filter\[([A-Za-z0-9_]+)\](?:\[([a-z]+)\])?$/.exec(key);
    if (!match) issue(key, 'unknown query parameter');
    const field = match[1] as string;
    const opRaw = (match[2] ?? 'eq') as FilterOp;
    assertSafeKey(field);
    // hasOwn: `filterable['constructor']` / `['__proto__']` would otherwise resolve to inherited objects.
    const spec = Object.hasOwn(config.filterable, field) ? config.filterable[field] : undefined;
    if (!spec) issue(`filter.${field}`, 'is not filterable');
    const allowed = spec.ops ?? DEFAULT_OPS;
    // A comma in an "eq" value means a list: filter[status]=new,won  ==  filter[status][in]=new,won
    const op: FilterOp = opRaw === 'eq' && String(flat[key]).includes(',') ? 'in' : opRaw;
    if (!allowed.includes(op)) issue(`filter.${field}`, `operator "${opRaw}" is not allowed`);
    const rawValue = flat[key];
    const values = (Array.isArray(rawValue) ? rawValue : [rawValue as string])
      .flatMap((v) => (op === 'in' ? v.split(',') : [v]))
      .map((v) => v.trim());
    const path = `filter.${field}`;
    if (values.length === 0 || values.some((v) => v === '')) issue(path, 'must not be empty');
    if (values.length > MAX_IN_VALUES) issue(path, `at most ${MAX_IN_VALUES} values`);
    const typed = values.map((v) => coerce(spec, v, path));

    const existing = (filter[field] as Record<string, unknown> | undefined) ?? undefined;
    if (op === 'eq') {
      filter[field] = typed[0];
    } else if (op === 'in') {
      filter[field] = { $in: typed };
    } else if (RANGE_OPS.includes(op)) {
      filter[field] = { ...(existing ?? {}), [`$${op}`]: typed[0] };
    }
  }

  return { filter, sort, page, pageSize, skip: (page - 1) * pageSize, limit: pageSize };
}
