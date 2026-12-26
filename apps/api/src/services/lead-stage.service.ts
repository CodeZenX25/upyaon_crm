import { Types } from 'mongoose';
import { ERROR_CODES, checkTransition } from '@re-crm/shared';
import type { ChangeStageBody, Lead, StageFieldName } from '@re-crm/shared';
import { createDomainEvent } from '../events/domain-event';
import { publishDomainEvent } from '../events/outbox';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, ValidationError } from '../lib/errors';
import { LeadModel } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { loadLead } from './lead-access';
import { isMetaLead, leadDestinations } from './lead-events';
import { toLead } from './lead-mapper';
import { getPipelineConfig } from './pipeline.service';

const CLOSED: readonly string[] = ['sold', 'lost'];

/**
 * Move a lead to another stage. The rules come from the pipeline config:
 *  1. the move must be one of the current stage's `allowedNext`
 *  2. the target's required fields must be filled (the request may supply them)
 *  3. Lost needs a lostReason, always
 * The write is conditional on the lead still being in the stage we read, so two people moving the
 * same lead at once cannot both succeed: the second gets 409. A StageHistory row and the
 * lead.stageChanged outbox event are written in the same transaction.
 */
export async function changeLeadStage(
  actor: Actor,
  id: string,
  body: ChangeStageBody,
  meta: RequestMeta,
): Promise<Lead> {
  requirePermission(actor, 'lead:update');
  const pipeline = await getPipelineConfig();
  const to = body.stage;

  return withTransaction(async (tx) => {
    const lead = await loadLead(actor, id, tx.session);
    if (lead.mergedInto)
      throw new ConflictError('This lead was merged into another one', {
        code: ERROR_CODES.LEAD_MERGED,
      });
    const from = lead.stage;
    if (body.expectedStage !== undefined && body.expectedStage !== from)
      throw new ConflictError('The lead was moved by someone else. Reload and try again.', {
        code: ERROR_CODES.VERSION_CONFLICT,
        details: { expected: body.expectedStage, actual: from },
      });
    if (body.lostReason !== undefined && to !== 'lost')
      throw new ValidationError('lostReason only applies when moving to Lost', {
        details: [{ path: 'lostReason', code: 'not_lost' }],
      });

    const f = body.fields ?? {};
    const after = {
      nextFollowUpAt: f.nextFollowUpAt !== undefined ? f.nextFollowUpAt : lead.nextFollowUpAt,
      budgetMin: f.budgetMin !== undefined ? f.budgetMin : lead.budgetMin,
      budgetMax: f.budgetMax !== undefined ? f.budgetMax : lead.budgetMax,
      projectInterestIds:
        f.projectInterestIds !== undefined ? f.projectInterestIds : lead.projectInterestIds,
      locationPreference:
        f.locationPreference !== undefined ? f.locationPreference : lead.locationPreference,
      flatSize: f.flatSize !== undefined ? f.flatSize : lead.flatSize,
      purpose: f.purpose !== undefined ? f.purpose : lead.purpose,
      timeline: f.timeline !== undefined ? f.timeline : lead.timeline,
      paymentMode: f.paymentMode !== undefined ? f.paymentMode : lead.paymentMode,
    };
    const has = (field: StageFieldName): boolean => {
      switch (field) {
        case 'ownerId':
          return lead.ownerId != null;
        case 'lostReason':
          return body.lostReason !== undefined;
        case 'emails':
          return lead.emails.length > 0;
        case 'projectInterestIds':
          return after.projectInterestIds.length > 0;
        default:
          return after[field] != null;
      }
    };

    const check = checkTransition(pipeline, from, to, has);
    if (check.reason)
      throw new ConflictError(
        check.reason === 'same_stage'
          ? 'The lead is already in this stage'
          : `A lead cannot move from ${from} to ${to}`,
        {
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
          details: {
            from,
            to,
            allowed: pipeline.stages.find((s) => s.key === from)?.allowedNext ?? [],
          },
        },
      );
    if (check.missing.length > 0)
      throw new ValidationError('Some required fields are missing for this stage', {
        code: ERROR_CODES.STAGE_REQUIREMENTS_NOT_MET,
        details: { missing: check.missing },
      });
    if (after.budgetMin != null && after.budgetMax != null && after.budgetMin > after.budgetMax)
      throw new ValidationError('budgetMin must not exceed budgetMax', {
        details: [{ path: 'fields.budgetMax', code: 'range_order' }],
      });

    const now = new Date();
    const closed = CLOSED.includes(to);
    const set: Record<string, unknown> = {
      stage: to,
      stageEnteredAt: now,
      lostReason: to === 'lost' ? (body.lostReason ?? null) : null,
      // A closed lead has nothing left to follow up.
      nextFollowUpAt: closed
        ? null
        : after.nextFollowUpAt instanceof Date || after.nextFollowUpAt === null
          ? after.nextFollowUpAt
          : new Date(after.nextFollowUpAt),
      budgetMin: after.budgetMin,
      budgetMax: after.budgetMax,
      locationPreference: after.locationPreference,
      flatSize: after.flatSize,
      purpose: after.purpose,
      timeline: after.timeline,
      paymentMode: after.paymentMode,
      projectInterestIds: after.projectInterestIds.map((p) => new Types.ObjectId(String(p))),
    };

    const updated = await LeadModel.findOneAndUpdate(
      { _id: lead._id, stage: from, mergedInto: null },
      { $set: set },
      { returnDocument: 'after', session: tx.session },
    );
    if (!updated)
      throw new ConflictError('The lead was changed by someone else. Reload and try again.', {
        code: ERROR_CODES.VERSION_CONFLICT,
      });

    await StageHistoryModel.create(
      [
        {
          leadId: lead._id,
          from,
          to,
          actorId: new Types.ObjectId(actor.id),
          at: now,
          durationMs: Math.max(0, now.getTime() - lead.stageEnteredAt.getTime()),
          lostReason: to === 'lost' ? (body.lostReason ?? null) : null,
          note: body.note ?? null,
        },
      ],
      { session: tx.session, ordered: true },
    );
    await recordAudit(
      {
        action: 'lead.stage_changed',
        actorId: actor.id,
        targetType: 'lead',
        targetId: String(lead._id),
        metadata: { from, to, lostReason: body.lostReason ?? null },
      },
      meta,
      tx.session,
    );
    await publishDomainEvent(
      tx,
      createDomainEvent({
        type: 'lead.stageChanged',
        aggregateType: 'lead',
        aggregateId: String(lead._id),
        // Ids and stage keys only: no names, phones or emails.
        payload: { leadId: String(lead._id), from, to, source: updated.source },
        actorId: actor.id,
        correlationId: meta.requestId,
      }),
      {
        destinations: leadDestinations({
          consentMarketing: updated.consent.marketing,
          isMetaLead: await isMetaLead(updated, tx.session),
        }),
      },
    );
    return toLead(updated);
  });
}
