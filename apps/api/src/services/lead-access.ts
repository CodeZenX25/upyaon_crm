import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { hasPermission, scopeFor } from '@re-crm/shared';
import type { Actor } from '../lib/auth/rbac';
import { NotFoundError } from '../lib/errors';
import { LeadModel } from '../models/lead.model';
import type { LeadDoc } from '../models/lead.model';

/**
 * Who may see which lead. Built on the role scope (all / team / own):
 *  - all  : every lead
 *  - team : leads of the actor's team, leads they own and leads they entered. Managers (who can
 *           assign) also see UNASSIGNED leads, because someone has to triage them.
 *  - own  : leads they own, and leads they entered themselves (a partner keeps seeing a referral
 *           even after it was assigned to an agent).
 * An actor with team scope but no team falls back to own.
 */
export function leadScopeFilter(actor: Actor): Record<string, unknown> {
  const scope = scopeFor(actor.roles);
  if (scope === 'all') return {};
  const me = new Types.ObjectId(actor.id);
  const clauses: Record<string, unknown>[] = [{ ownerId: me }, { createdBy: me }];
  if (scope === 'team') {
    if (actor.teamId) clauses.push({ teamId: new Types.ObjectId(actor.teamId) });
    if (hasPermission(actor.roles, 'lead:assign') && actor.teamId) clauses.push({ ownerId: null });
  }
  return { $or: clauses };
}

export interface LeadAccessFields {
  ownerId?: Types.ObjectId | string | null;
  teamId?: Types.ObjectId | string | null;
  createdBy?: Types.ObjectId | string | null;
}

const same = (a: unknown, b: string | null) => a != null && b != null && String(a) === b;

/** The same rule as `leadScopeFilter`, for a lead already in memory. */
export function canAccessLead(actor: Actor, lead: LeadAccessFields): boolean {
  const scope = scopeFor(actor.roles);
  if (scope === 'all') return true;
  if (same(lead.ownerId, actor.id) || same(lead.createdBy, actor.id)) return true;
  if (scope !== 'team' || !actor.teamId) return false;
  if (same(lead.teamId, actor.teamId)) return true;
  return lead.ownerId == null && hasPermission(actor.roles, 'lead:assign');
}

/**
 * Load a lead the actor may see. Missing, deleted and out-of-scope leads all give the same 404,
 * so a caller cannot probe which ids exist.
 */
export async function loadLead(
  actor: Actor,
  leadId: string,
  session?: ClientSession,
): Promise<InstanceType<typeof LeadModel>> {
  const lead = Types.ObjectId.isValid(leadId)
    ? await LeadModel.findById(leadId).session(session ?? null)
    : null;
  if (!lead || !canAccessLead(actor, lead)) throw new NotFoundError('Lead not found');
  return lead;
}

export type LeadRow = LeadDoc & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };
