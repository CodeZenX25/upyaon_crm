import { Types } from 'mongoose';
import { hasPermission, scopeFor } from '@re-crm/shared';
import type { Permission, RecordScope, Role } from '@re-crm/shared';
import { ForbiddenError } from '../errors';

/** The authenticated caller, loaded fresh from the database on every request. */
export interface Actor {
  id: string;
  roles: Role[];
  teamId: string | null;
}

/** RBAC guard. Call it at the top of every service function that needs a permission. */
export function requirePermission(actor: Actor, permission: Permission): void {
  if (!hasPermission(actor.roles, permission))
    throw new ForbiddenError('You do not have permission to do this');
}

export function recordScope(actor: Actor): RecordScope {
  return scopeFor(actor.roles);
}

export interface ScopeFields {
  /** Field holding the owning user id (e.g. `assignedTo`; use `_id` for the users collection). */
  ownerField: string;
  /** Field holding the team id (e.g. `teamId`). */
  teamField: string;
}

/**
 * Mongo filter limiting a query to the records the actor may see:
 *  - all  -> {} (no restriction)
 *  - team -> records of the actor's team, plus their own
 *  - own  -> records the actor owns
 * An actor with team scope but no team degrades to own. AND it with the client's filters.
 */
export function scopeFilter(actor: Actor, fields: ScopeFields): Record<string, unknown> {
  const scope = recordScope(actor);
  if (scope === 'all') return {};
  const own = { [fields.ownerField]: new Types.ObjectId(actor.id) };
  if (scope === 'team' && actor.teamId)
    return { $or: [{ [fields.teamField]: new Types.ObjectId(actor.teamId) }, own] };
  return own;
}

/** Same rule for a record already in memory (e.g. before a write). */
export function canAccessRecord(
  actor: Actor,
  record: { ownerId?: string | null; teamId?: string | null },
): boolean {
  const scope = recordScope(actor);
  if (scope === 'all') return true;
  if (record.ownerId && record.ownerId === actor.id) return true;
  return scope === 'team' && !!actor.teamId && record.teamId === actor.teamId;
}
