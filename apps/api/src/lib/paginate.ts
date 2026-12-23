import type { QueryFilter, Model } from 'mongoose';
import type { Paginated } from '@re-crm/shared';
import type { ListQuery } from './list-query';

/**
 * Run a list query against a model.
 * `baseFilter` is trusted server-side scoping (e.g. tenant / ownership) and is AND-ed
 * with the client's whitelisted filters.
 */
export async function paginate<T>(
  model: Model<T>,
  query: ListQuery,
  baseFilter: QueryFilter<T> = {},
  opts: { select?: string; lean?: boolean } = {},
): Promise<Paginated<unknown>> {
  const filter = { $and: [baseFilter, query.filter] } as QueryFilter<T>;
  const find = model.find(filter).sort(query.sort).skip(query.skip).limit(query.limit);
  if (opts.select) find.select(opts.select);
  const [items, total] = await Promise.all([
    opts.lean ? find.lean().exec() : find.exec(),
    model.countDocuments(filter).exec(),
  ]);
  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}
