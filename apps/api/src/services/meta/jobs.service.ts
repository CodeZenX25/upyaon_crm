/** The dead-letter list: lead jobs that used up their attempts, and starting them again. */
import { Types } from 'mongoose';
import type { MetaFailedJob, OutboxEventFields, Paginated } from '@re-crm/shared';
import { requirePermission } from '../../lib/auth/rbac';
import type { Actor } from '../../lib/auth/rbac';
import { NotFoundError } from '../../lib/errors';
import { buildListQuery } from '../../lib/list-query';
import type { ListQueryConfig } from '../../lib/list-query';
import { paginate } from '../../lib/paginate';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { recordAudit } from '../audit.service';
import type { RequestMeta } from '../audit.service';
import { jobErrorOf } from './errors';

const LIST: ListQueryConfig = {
  sortable: ['updatedAt'],
  filterable: {},
  defaultSort: '-updatedAt',
};
const FAILED = { destination: 'meta_leadgen' as const, status: 'failed' as const };

export async function listFailedJobs(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<MetaFailedJob>> {
  requirePermission(actor, 'campaign:read');
  const page = await paginate<OutboxEventFields>(
    OutboxEventModel,
    buildListQuery(params, LIST),
    FAILED,
  );
  return {
    ...page,
    items: (page.items as Array<OutboxEventFields & { _id: unknown }>).map((j) => ({
      id: String(j._id),
      leadgenId: j.aggregateId,
      error: jobErrorOf(j.lastError),
      attempts: j.attempts,
      failedAt: (j.updatedAt ?? new Date(0)).toISOString(),
    })),
  };
}

/** Give failed jobs a fresh set of attempts. Only touches jobs that are failed right now. */
export async function requeueFailedJobs(
  which: { id?: string; pageId?: string; leadgenIds?: string[] } = {},
): Promise<number> {
  const res = await OutboxEventModel.updateMany(
    {
      ...FAILED,
      ...(which.id ? { _id: new Types.ObjectId(which.id) } : {}),
      ...(which.pageId ? { 'payload.pageId': which.pageId } : {}),
      ...(which.leadgenIds ? { aggregateId: { $in: which.leadgenIds } } : {}),
    },
    { $set: { status: 'pending', attempts: 0, nextAttemptAt: new Date(), lastError: null } },
  );
  return res.modifiedCount;
}

/** The admin's retry button: one job, or all of them. */
export async function retryFailedJobs(
  actor: Actor,
  id: string | null,
  meta: RequestMeta,
): Promise<{ retried: number }> {
  requirePermission(actor, 'settings:manage');
  const retried = await requeueFailedJobs(id ? { id } : {});
  if (id && retried === 0) throw new NotFoundError('This job is not waiting for a retry');
  await recordAudit(
    {
      action: 'meta.jobs_retried',
      actorId: actor.id,
      targetType: 'meta_job',
      ...(id ? { targetId: id } : {}),
      metadata: { retried },
    },
    meta,
  );
  return { retried };
}
