import { Types } from 'mongoose';
import type { SavedFilter, SavedFilterBody } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import { LeadFilterModel } from '../models/lead-filter.model';
import { toSavedFilter } from './lead-mapper';
import { LEAD_LIST_CONFIG } from './lead.service';

const MAX_SAVED_FILTERS = 50;
const SPECIAL = new Set(['search', 'unassigned']);

/** Saved filters are private. The query is checked against the same whitelist as a real list call. */
export async function listSavedFilters(actor: Actor): Promise<SavedFilter[]> {
  requirePermission(actor, 'lead:read');
  const rows = await LeadFilterModel.find({ ownerId: new Types.ObjectId(actor.id) }).sort({
    nameKey: 1,
  });
  return rows.map(toSavedFilter);
}

export async function createSavedFilter(actor: Actor, body: SavedFilterBody): Promise<SavedFilter> {
  requirePermission(actor, 'lead:read');
  const params = new URLSearchParams(body.query);
  if (params.has('savedFilterId') || params.has('page'))
    throw new ValidationError('A saved filter cannot contain page or savedFilterId', {
      details: [{ path: 'query', code: 'not_allowed' }],
    });
  const rest = new URLSearchParams();
  for (const [k, v] of params) if (!SPECIAL.has(k)) rest.append(k, v);
  buildListQuery(rest, LEAD_LIST_CONFIG); // throws 422 for unknown or malformed filters

  const ownerId = new Types.ObjectId(actor.id);
  if ((await LeadFilterModel.countDocuments({ ownerId })) >= MAX_SAVED_FILTERS)
    throw new ConflictError(`You can save at most ${MAX_SAVED_FILTERS} filters`);
  const doc = await LeadFilterModel.create({
    ownerId,
    name: body.name,
    nameKey: body.name.toLowerCase(),
    query: params.toString(),
  });
  return toSavedFilter(doc);
}

export async function deleteSavedFilter(actor: Actor, id: string): Promise<void> {
  requirePermission(actor, 'lead:read');
  const res = Types.ObjectId.isValid(id)
    ? await LeadFilterModel.deleteOne({ _id: id, ownerId: new Types.ObjectId(actor.id) })
    : { deletedCount: 0 };
  if (res.deletedCount === 0) throw new NotFoundError('Saved filter not found');
}
