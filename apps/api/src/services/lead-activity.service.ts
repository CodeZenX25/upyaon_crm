import { Types } from 'mongoose';
import { CONTACT_ACTIVITY_TYPES, ERROR_CODES } from '@re-crm/shared';
import type { Activity, AddActivityBody, Paginated } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadActivityModel } from '../models/lead-activity.model';
import type { LeadActivityDoc } from '../models/lead-activity.model';
import { LeadModel } from '../models/lead.model';
import { loadLead } from './lead-access';
import { toActivity } from './lead-mapper';

const CLOCK_SKEW_MS = 5 * 60_000;

export const ACTIVITY_LIST_CONFIG: ListQueryConfig = {
  sortable: ['occurredAt', 'createdAt'],
  filterable: {
    type: { type: 'enum', values: ['call', 'whatsapp', 'sms', 'email', 'note', 'visit'] },
    actorId: { type: 'objectId' },
  },
  defaultSort: '-occurredAt',
  maxPageSize: 100,
};

/**
 * Log a call, message, email, note or visit. In the same transaction the lead's lastActivityAt moves
 * forward and, for the first attempt to reach the lead, firstContactedAt is set.
 */
export async function addActivity(
  actor: Actor,
  leadId: string,
  body: AddActivityBody,
): Promise<Activity> {
  requirePermission(actor, 'lead:update');
  const occurredAt = body.occurredAt ? new Date(body.occurredAt) : new Date();
  if (occurredAt.getTime() > Date.now() + CLOCK_SKEW_MS)
    throw new ValidationError('An activity cannot happen in the future', {
      details: [{ path: 'occurredAt', code: 'future' }],
    });

  return withTransaction(async (tx) => {
    const lead = await loadLead(actor, leadId, tx.session);
    if (lead.mergedInto)
      throw new ConflictError('This lead was merged into another one', {
        code: ERROR_CODES.LEAD_MERGED,
      });

    const [activity] = await LeadActivityModel.create(
      [
        {
          leadId: lead._id,
          type: body.type,
          direction: body.direction ?? null,
          outcome: body.outcome ?? null,
          durationSeconds: body.durationSeconds ?? null,
          summary: body.summary ?? null,
          occurredAt,
          actorId: new Types.ObjectId(actor.id),
          system: false,
          projectId: body.projectId ? new Types.ObjectId(body.projectId) : null,
        },
      ],
      { session: tx.session, ordered: true },
    );
    if (!activity) throw new Error('activity not created');

    const set: Record<string, unknown> = {};
    if (!lead.lastActivityAt || occurredAt > lead.lastActivityAt) set.lastActivityAt = occurredAt;
    if (
      CONTACT_ACTIVITY_TYPES.includes(body.type) &&
      (!lead.firstContactedAt || occurredAt < lead.firstContactedAt)
    )
      set.firstContactedAt = occurredAt;
    if (body.nextFollowUpAt !== undefined)
      set.nextFollowUpAt = body.nextFollowUpAt ? new Date(body.nextFollowUpAt) : null;
    if (Object.keys(set).length > 0)
      await LeadModel.updateOne({ _id: lead._id }, { $set: set }, { session: tx.session });
    return toActivity(activity);
  });
}

export async function listActivities(
  actor: Actor,
  leadId: string,
  params: URLSearchParams,
): Promise<Paginated<Activity>> {
  requirePermission(actor, 'lead:read');
  const lead = await loadLead(actor, leadId);
  const query = buildListQuery(params, ACTIVITY_LIST_CONFIG);
  const page = await paginate<LeadActivityDoc>(LeadActivityModel, query, { leadId: lead._id });
  return {
    ...page,
    items: (page.items as Array<LeadActivityDoc & { _id: Types.ObjectId }>).map(toActivity),
  };
}
