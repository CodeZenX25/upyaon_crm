/** Where leads come from: sources without a rule, and results per agent per source. */
import type { Types } from 'mongoose';
import type { PipelineStage } from 'mongoose';
import {
  AgentSourceQuerySchema,
  CLOSED_STAGES,
  QUALIFIED_STAGES,
  SOURCE_ID_FIELD,
  SOURCE_MATCH_TYPES,
  SOURCE_NAME_FIELD,
  UnmatchedQuerySchema,
} from '@re-crm/shared';
import type {
  AgentSourceRow,
  AssignExistingBody,
  AssignExistingResult,
  Paginated,
  UnmatchedSource,
} from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { buildListQuery } from '../lib/list-query';
import type { ListQuery, ListQueryConfig } from '../lib/list-query';
import { AssignmentRuleModel } from '../models/assignment-rule.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { UserModel } from '../models/user.model';
import { liveRuleFilter } from './assignment-engine';
import { recordAudits } from './audit.service';
import type { RequestMeta } from './audit.service';
import { leadScopeFilter } from './lead-access';
import { assertAssignable } from './lead.service';
import { notify } from './notification.service';

const DAY = 86_400_000;
const CHUNK = 500;

/** Split the report's own parameters from the paging ones, which the list parser checks. */
function readParams(params: URLSearchParams, own: string[], config: ListQueryConfig) {
  const rest = new URLSearchParams([...params].filter(([k]) => !own.includes(k)));
  const mine = Object.fromEntries([...params].filter(([k]) => own.includes(k)));
  return { mine, query: buildListQuery(rest, config) };
}

/** Leads the actor may see from the last `days`, each with `t`, the touch that created it. */
const leadsWithTouch = (actor: Actor, days: number): PipelineStage[] => [
  {
    $match: {
      $and: [
        leadScopeFilter(actor),
        { mergedInto: null, createdAt: { $gte: new Date(Date.now() - days * DAY) } },
      ],
    },
  },
  {
    $lookup: {
      from: LeadAttributionModel.collection.name,
      localField: '_id',
      foreignField: 'leadId',
      as: 'attribution',
    },
  },
  { $set: { t: { $first: '$attribution.firstTouch' } } },
];

async function pageOf<T>(pipeline: PipelineStage[], q: ListQuery): Promise<Paginated<T>> {
  const [r] = await LeadModel.aggregate<{ items: T[]; total: Array<{ n: number }> }>([
    ...pipeline,
    {
      $facet: {
        items: [{ $sort: q.sort }, { $skip: q.skip }, { $limit: q.limit }],
        total: [{ $count: 'n' }],
      },
    },
  ]);
  const total = r?.total[0]?.n ?? 0;
  return {
    items: r?.items ?? [],
    page: q.page,
    pageSize: q.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
  };
}

/**
 * Sources that sent new leads and that no rule covers right now. A lead is listed under its most
 * specific source, and an ad is covered when its ad set, campaign or form has a rule.
 */
export async function listUnmatchedSources(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<UnmatchedSource>> {
  requirePermission(actor, 'lead:assign');
  const { mine, query } = readParams(params, ['days'], {
    sortable: ['leads', 'unassigned', 'lastLeadAt'],
    filterable: {},
    defaultSort: '-leads',
  });
  const { days } = UnmatchedQuerySchema.parse(mine);
  const live = await AssignmentRuleModel.find(liveRuleFilter()).select('matchType metaId').lean();
  const covered = SOURCE_MATCH_TYPES.map((type) => ({
    [`t.${SOURCE_ID_FIELD[type]}`]: {
      $in: live.filter((r) => r.matchType === type).map((r) => r.metaId),
    },
  }));
  const pick = (value: (type: (typeof SOURCE_MATCH_TYPES)[number]) => unknown) => ({
    $switch: {
      branches: SOURCE_MATCH_TYPES.map((type) => ({
        case: { $eq: [{ $type: `$t.${SOURCE_ID_FIELD[type]}` }, 'string'] },
        then: value(type),
      })),
      default: null,
    },
  });
  const page = await pageOf<Omit<UnmatchedSource, 'lastLeadAt'> & { lastLeadAt: Date }>(
    [
      ...leadsWithTouch(actor, days),
      { $match: { $nor: covered } },
      {
        $set: {
          matchType: pick((type) => type),
          metaId: pick((type) => `$t.${SOURCE_ID_FIELD[type]}`),
          sourceName: pick((type) => `$t.${SOURCE_NAME_FIELD[type]}`),
        },
      },
      { $match: { matchType: { $ne: null } } },
      { $sort: { createdAt: 1 } },
      {
        $group: {
          _id: { matchType: '$matchType', metaId: '$metaId' },
          name: { $last: '$sourceName' },
          campaignName: { $last: '$t.campaignName' },
          leads: { $sum: 1 },
          unassigned: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$ownerId', null] },
                    { $not: [{ $in: ['$stage', [...CLOSED_STAGES]] }] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          lastLeadAt: { $last: '$createdAt' },
        },
      },
    ],
    query,
  );
  return {
    ...page,
    items: page.items.map((r) => {
      const { matchType, metaId } = (r as unknown as { _id: UnmatchedSource })._id;
      return {
        matchType,
        metaId,
        name: r.name ?? null,
        campaignName: r.campaignName ?? null,
        leads: r.leads,
        unassigned: r.unassigned,
        lastLeadAt: r.lastLeadAt.toISOString(),
      };
    }),
  };
}

/**
 * Give the unassigned, still open leads of one source to an agent. A dry run only counts. Leads
 * that get an owner while this runs are left alone.
 */
export async function assignExistingLeads(
  actor: Actor,
  body: AssignExistingBody,
  meta: RequestMeta,
): Promise<AssignExistingResult> {
  requirePermission(actor, 'lead:assign');
  const { ownerId, teamId } = await assertAssignable(actor, body.agentId);
  const ids = (await LeadAttributionModel.distinct('leadId', {
    [`firstTouch.${SOURCE_ID_FIELD[body.matchType]}`]: body.metaId,
  })) as Types.ObjectId[];
  const waiting = (some: Types.ObjectId[]) => ({
    $and: [
      leadScopeFilter(actor),
      { _id: { $in: some }, ownerId: null, mergedInto: null, stage: { $nin: [...CLOSED_STAGES] } },
    ],
  });

  let matched = 0;
  let assigned = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    if (body.dryRun) {
      matched += await LeadModel.countDocuments(waiting(chunk));
      continue;
    }
    // A concurrent change to one of these leads makes the transaction start over.
    const done = await withTransaction(async (tx) => {
      const leads = await LeadModel.find(waiting(chunk)).select('_id').session(tx.session).lean();
      if (leads.length === 0) return 0;
      await LeadModel.updateMany(
        { _id: { $in: leads.map((l) => l._id) }, ownerId: null },
        { $set: { ownerId, teamId, assignedAt: new Date() } },
        { session: tx.session },
      );
      await recordAudits(
        leads.map((l) => ({
          action: 'lead.assigned' as const,
          actorId: actor.id,
          targetType: 'lead',
          targetId: String(l._id),
          metadata: {
            via: 'source',
            matchType: body.matchType,
            metaId: body.metaId,
            ownerId: String(ownerId),
            previousOwnerId: null,
          },
        })),
        meta,
        tx.session,
      );
      if (String(ownerId) !== actor.id)
        await notify(
          [
            {
              userId: ownerId,
              type: 'lead.assigned',
              count: leads.length,
              leadId: leads.length === 1 ? (leads[0]?._id as Types.ObjectId) : null,
            },
          ],
          tx.session,
        );
      return leads.length;
    });
    matched += done;
    assigned += done;
  }
  return { dryRun: body.dryRun, matched, assigned };
}

/**
 * Leads, qualified leads and site visits per current owner per source. "Qualified" and "visited"
 * look at the stage history, so a lead that was lost later still counts.
 */
export async function agentSourceReport(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<AgentSourceRow>> {
  requirePermission(actor, 'report:read');
  const { mine, query } = readParams(params, ['days', 'by'], {
    sortable: ['leads', 'qualified', 'siteVisits'],
    filterable: {},
    defaultSort: '-leads',
  });
  const { days, by } = AgentSourceQuerySchema.parse(mine);
  const reached = (stages: readonly string[]) => ({
    $sum: {
      $cond: [{ $gt: [{ $size: { $setIntersection: ['$history.to', [...stages]] } }, 0] }, 1, 0],
    },
  });
  const page = await pageOf<
    Pick<AgentSourceRow, 'leads' | 'qualified' | 'siteVisits' | 'sourceName'> & {
      _id: { agentId: Types.ObjectId | null; sourceId: string };
    }
  >(
    [
      ...leadsWithTouch(actor, days),
      { $match: { [`t.${SOURCE_ID_FIELD[by]}`]: { $type: 'string' } } },
      {
        $lookup: {
          from: StageHistoryModel.collection.name,
          localField: '_id',
          foreignField: 'leadId',
          as: 'history',
        },
      },
      { $sort: { createdAt: 1 } },
      {
        $group: {
          _id: { agentId: '$ownerId', sourceId: `$t.${SOURCE_ID_FIELD[by]}` },
          sourceName: { $last: `$t.${SOURCE_NAME_FIELD[by]}` },
          leads: { $sum: 1 },
          qualified: reached(QUALIFIED_STAGES),
          siteVisits: reached(['site_visit_done']),
        },
      },
    ],
    query,
  );
  const users = await UserModel.find({
    _id: { $in: page.items.flatMap((r) => r._id.agentId ?? []) },
  })
    .select('name')
    .lean();
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  return {
    ...page,
    items: page.items.map((r) => ({
      agentId: r._id.agentId ? String(r._id.agentId) : null,
      agentName: names.get(String(r._id.agentId)) ?? null,
      sourceId: r._id.sourceId,
      sourceName: r.sourceName ?? null,
      leads: r.leads,
      qualified: r.qualified,
      siteVisits: r.siteVisits,
    })),
  };
}
