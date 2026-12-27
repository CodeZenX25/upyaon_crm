import type { Types } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type { BulkAssignBody, BulkAssignResult, Lead, LeadSource } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, NotFoundError } from '../lib/errors';
import { toAppError } from '../lib/error-mapper';
import { LeadModel } from '../models/lead.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { decideOwner } from './assignment-engine';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { loadLead } from './lead-access';
import { toLead } from './lead-mapper';
import { assertAssignable } from './lead.service';

type Chosen = {
  ownerId: Types.ObjectId | null;
  teamId: Types.ObjectId | null;
  auto?: { ruleId: string | null };
};

async function applyAssignment(
  actor: Actor,
  leadId: string,
  choose: (lead: {
    _id: Types.ObjectId;
    source: LeadSource;
    projectInterestIds: Types.ObjectId[];
  }) => Promise<Chosen | null>,
  via: 'manual' | 'auto',
  meta: RequestMeta,
): Promise<Lead> {
  return withTransaction(async (tx) => {
    const lead = await loadLead(actor, leadId, tx.session);
    if (lead.mergedInto)
      throw new ConflictError('This lead was merged into another one', {
        code: ERROR_CODES.LEAD_MERGED,
      });
    const chosen = await choose(lead);
    if (!chosen?.ownerId) throw new NotFoundError('No agent is available for this lead');
    const updated = await LeadModel.findOneAndUpdate(
      { _id: lead._id, mergedInto: null },
      { $set: { ownerId: chosen.ownerId, teamId: chosen.teamId, assignedAt: new Date() } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!updated) throw new NotFoundError('Lead not found');
    await recordAudit(
      {
        action: 'lead.assigned',
        actorId: actor.id,
        targetType: 'lead',
        targetId: String(lead._id),
        metadata: {
          via,
          ...(chosen.auto ? { ruleId: chosen.auto.ruleId } : {}),
          ownerId: String(chosen.ownerId),
          previousOwnerId: lead.ownerId ? String(lead.ownerId) : null,
        },
      },
      meta,
      tx.session,
    );
    return toLead(updated);
  });
}

/** Hand a lead to a named person. The person must be an active agent or manager the actor may assign to. */
export async function assignLead(
  actor: Actor,
  leadId: string,
  ownerId: string,
  meta: RequestMeta,
): Promise<Lead> {
  requirePermission(actor, 'lead:assign');
  const assignee = await assertAssignable(actor, ownerId);
  return applyAssignment(actor, leadId, async () => assignee, 'manual', meta);
}

/** Let the assignment rules pick the owner for an existing lead. */
export async function autoAssignLead(
  actor: Actor,
  leadId: string,
  meta: RequestMeta,
): Promise<Lead> {
  requirePermission(actor, 'lead:assign');
  return applyAssignment(
    actor,
    leadId,
    async (lead) => {
      const from = await LeadAttributionModel.findOne({ leadId: lead._id }).lean();
      return decideOwner(
        { source: lead.source, projectInterestIds: lead.projectInterestIds.map(String) },
        from?.firstTouch ?? {},
      );
    },
    'auto',
    meta,
  );
}

/**
 * Assign many leads. Each lead is its own transaction: one that fails (not found, out of scope,
 * already merged) is reported in `results` and does not stop the others.
 */
export async function bulkAssign(
  actor: Actor,
  body: BulkAssignBody,
  meta: RequestMeta,
): Promise<BulkAssignResult> {
  requirePermission(actor, 'lead:assign');
  const assignee = body.ownerId ? await assertAssignable(actor, body.ownerId) : null;
  const results: BulkAssignResult['results'] = [];
  for (const leadId of body.leadIds) {
    try {
      const lead = assignee
        ? await applyAssignment(actor, leadId, async () => assignee, 'manual', meta)
        : await autoAssignLead(actor, leadId, meta);
      results.push({ leadId, ok: true, ownerId: lead.ownerId, error: null });
    } catch (err) {
      results.push({ leadId, ok: false, ownerId: null, error: toAppError(err).appError.code });
    }
  }
  const assigned = results.filter((r) => r.ok).length;
  return { assigned, failed: results.length - assigned, results };
}
