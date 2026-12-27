/**
 * Who gets a new lead. The one entry point for every channel, so a webhook, a file and a website
 * form decide alike: source rules (ad, ad set, campaign, form), then the generic rules of Step 6.
 */
import type { ClientSession, Types } from 'mongoose';
import { SOURCE_ID_FIELD, SOURCE_MATCH_TYPES } from '@re-crm/shared';
import type { RuleFallback, SourceMatchType, TouchInput } from '@re-crm/shared';
import { AssignmentRuleModel } from '../models/assignment-rule.model';
import type { AssignmentRuleDoc } from '../models/assignment-rule.model';
import { UserModel } from '../models/user.model';
import {
  ASSIGNABLE_ROLES,
  findPool,
  getAssignmentConfig,
  pickAssignees,
  takeTurns,
} from './assignment.service';
import type { AssignmentContext, PoolMember } from './assignment.service';
import { recordAudits } from './audit.service';
import type { RequestMeta } from './audit.service';
import { notify } from './notification.service';

export type SourceIds = Pick<TouchInput, 'adId' | 'adsetId' | 'campaignId' | 'formId'>;

export interface OwnerDecision {
  /** null = a rule decided that nobody gets it yet. */
  ownerId: Types.ObjectId | null;
  teamId: Types.ObjectId | null;
  via: string;
  /** Present when the system chose, absent when a person did. */
  auto?: {
    ruleId: string | null;
    source?: {
      matchType: SourceMatchType;
      metaId: string;
      metaName: string | null;
      agentId: Types.ObjectId;
      /** Set when the agent could not take the lead, with the people to tell. */
      fallback: { kind: RuleFallback; notify: Types.ObjectId[] } | null;
    };
  };
}

type Rule = AssignmentRuleDoc & { _id: Types.ObjectId };
const keyOf = (type: SourceMatchType, id: string) => `${type}:${id}`;

/** Rules that count at `now`. Also used by the report of sources without a rule. */
export const liveRuleFilter = (now = new Date()) => ({
  active: true,
  $and: [
    { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
    { $or: [{ validTo: null }, { validTo: { $gte: now } }] },
  ],
});

/** The winning rule for each source that has one. */
async function loadRules(sources: SourceIds[]): Promise<Map<string, Rule>> {
  const wanted = SOURCE_MATCH_TYPES.flatMap((matchType) => {
    const ids = new Set(sources.flatMap((s) => s[SOURCE_ID_FIELD[matchType]] ?? []));
    return ids.size > 0 ? [{ matchType, metaId: { $in: [...ids] } }] : [];
  });
  const winners = new Map<string, Rule>();
  if (wanted.length === 0) return winners;
  const rules = (await AssignmentRuleModel.find({ ...liveRuleFilter(), $or: wanted })
    .sort({ priority: 1, createdAt: 1, _id: 1 })
    .lean()) as Rule[];
  for (const r of rules) {
    const key = keyOf(r.matchType, r.metaId);
    if (!winners.has(key)) winners.set(key, r);
  }
  return winners;
}

function matchRule(rules: Map<string, Rule>, s: SourceIds): Rule | null {
  for (const type of SOURCE_MATCH_TYPES) {
    const id = s[SOURCE_ID_FIELD[type]];
    const rule = id ? rules.get(keyOf(type, id)) : undefined;
    if (rule) return rule;
  }
  return null;
}

/** Managers of the team, on leave or not. A team without one: the administrators. */
async function whoToTell(teamId: Types.ObjectId | null): Promise<Types.ObjectId[]> {
  const find = (filter: Record<string, unknown>) =>
    UserModel.find({ ...filter, status: 'active' })
      .select('_id')
      .lean();
  const managers = teamId ? await find({ roles: 'SALES_MANAGER', teamId }) : [];
  const people = managers.length > 0 ? managers : await find({ roles: 'ADMIN' });
  return people.map((p) => p._id as Types.ObjectId);
}

/** Decide `count` leads that all matched `rule`. */
async function applyRule(rule: Rule, count: number): Promise<OwnerDecision[]> {
  const ruleId = String(rule._id);
  const { matchType, metaId, metaName, agentId } = rule;
  const make = (
    m: PoolMember | null,
    fallback: Rule['fallback'] | null,
    tell: Types.ObjectId[],
  ) => ({
    ownerId: m?.id ?? null,
    teamId: m?.teamId ?? null,
    via: `source:${matchType}`,
    auto: {
      ruleId,
      source: {
        matchType,
        metaId,
        metaName,
        agentId,
        fallback: fallback ? { kind: fallback, notify: tell } : null,
      },
    },
  });

  const [agent] = await findPool({ _id: agentId, roles: { $in: [...ASSIGNABLE_ROLES] } });
  if (agent) return Array.from({ length: count }, () => make(agent, null, []));

  // Away, deactivated, or no longer someone who takes leads.
  const away = await UserModel.findById(agentId).select('teamId').lean();
  const teamId = (away?.teamId as Types.ObjectId | null | undefined) ?? null;
  const role = { ROUND_ROBIN: 'AGENT', MANAGER: 'SALES_MANAGER', UNASSIGNED: null }[rule.fallback];
  const pool = role && teamId ? await findPool({ roles: role, teamId }) : [];
  const owners =
    pool.length > 0 ? await takeTurns(`rr:source:${ruleId}:${rule.fallback}`, pool, count) : [];
  const tell = await whoToTell(teamId);
  return Array.from({ length: count }, (_, i) => make(owners[i] ?? null, rule.fallback, tell));
}

/**
 * Decide the owner of each new lead, in order. `null` = no rule had anything to say (or automatic
 * assignment is switched off): the lead waits for a manager.
 */
export async function decideOwners(
  ctx: AssignmentContext,
  sources: SourceIds[],
): Promise<Array<OwnerDecision | null>> {
  const out: Array<OwnerDecision | null> = sources.map(() => null);
  const { enabled } = await getAssignmentConfig();
  const rules = enabled ? await loadRules(sources) : new Map<string, Rule>();

  const byRule = new Map<Rule, number[]>();
  const rest: number[] = [];
  sources.forEach((s, i) => {
    const rule = matchRule(rules, s);
    if (rule) byRule.set(rule, [...(byRule.get(rule) ?? []), i]);
    else rest.push(i);
  });
  for (const [rule, indexes] of byRule) {
    const decided = await applyRule(rule, indexes.length);
    indexes.forEach((at, i) => (out[at] = decided[i] ?? null));
  }
  const picked = await pickAssignees(ctx, rest.length);
  rest.forEach((at, i) => {
    const p = picked[i];
    if (p)
      out[at] = { ownerId: p.ownerId, teamId: p.teamId, via: p.via, auto: { ruleId: p.ruleId } };
  });
  return out;
}

export async function decideOwner(
  ctx: AssignmentContext,
  source: SourceIds = {},
): Promise<OwnerDecision | null> {
  return (await decideOwners(ctx, [source]))[0] ?? null;
}

/**
 * Write down what was decided for leads that were just created: an audit entry per automatic
 * assignment, a notification per lead for its owner, and one per rule for the manager when a
 * fallback was used. Call it in the transaction that creates the leads.
 */
export async function recordDecisions(
  items: Array<{ leadId: Types.ObjectId; decision: OwnerDecision | null }>,
  actorId: string | null,
  meta: RequestMeta,
  session: ClientSession,
): Promise<void> {
  await recordAudits(
    items.flatMap(({ leadId, decision: d }) =>
      d?.auto
        ? [
            {
              action: 'lead.auto_assigned' as const,
              actorId,
              targetType: 'lead',
              targetId: String(leadId),
              metadata: {
                ruleId: d.auto.ruleId,
                via: d.via,
                ownerId: d.ownerId ? String(d.ownerId) : null,
                ...(d.auto.source
                  ? {
                      matchType: d.auto.source.matchType,
                      metaId: d.auto.source.metaId,
                      fallback: d.auto.source.fallback?.kind ?? null,
                    }
                  : {}),
              },
            },
          ]
        : [],
    ),
    meta,
    session,
  );

  const forOwners = items.flatMap(({ leadId, decision: d }) =>
    d?.ownerId && String(d.ownerId) !== actorId
      ? [
          {
            userId: d.ownerId,
            type: 'lead.assigned' as const,
            leadId,
            ruleId: d.auto?.ruleId ?? null,
            sourceName: d.auto?.source ? (d.auto.source.metaName ?? d.auto.source.metaId) : null,
          },
        ]
      : [],
  );
  const missed = new Map<string, typeof items>();
  for (const item of items) {
    const auto = item.decision?.auto;
    if (auto?.source?.fallback && auto.ruleId)
      missed.set(auto.ruleId, [...(missed.get(auto.ruleId) ?? []), item]);
  }
  const forManagers = [...missed].flatMap(([ruleId, group]) => {
    const source = group[0]?.decision?.auto?.source;
    return (source?.fallback?.notify ?? []).map((userId) => ({
      userId,
      type: 'lead.rule_fallback' as const,
      leadId: group.length === 1 ? (group[0]?.leadId ?? null) : null,
      count: group.length,
      ruleId,
      sourceName: source?.metaName ?? source?.metaId ?? null,
      agentId: source?.agentId ?? null,
      fallback: source?.fallback?.kind ?? null,
    }));
  });
  await notify([...forOwners, ...forManagers], session);
}
