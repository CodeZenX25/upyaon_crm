import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { CLOSED_STAGES, DEFAULT_ASSIGNMENT_CONFIG, AssignmentConfigSchema } from '@re-crm/shared';
import type {
  AssignmentConfigBody,
  AssignmentRule,
  AssignmentStrategy,
  LeadSource,
} from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { logger } from '../lib/logger';
import { AssignmentConfigModel, AssignmentCounterModel } from '../models/lead-config.model';
import { LeadModel } from '../models/lead.model';
import { UserModel } from '../models/user.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';

const KEY = 'default';

/** Roles that can own leads. Auto-assignment without an explicit agent list uses AGENT only. */
export const ASSIGNABLE_ROLES = ['AGENT', 'SALES_MANAGER'] as const;

export async function getAssignmentConfig(): Promise<AssignmentConfigBody> {
  const doc = await AssignmentConfigModel.findOne({ key: KEY }).lean();
  if (!doc) return DEFAULT_ASSIGNMENT_CONFIG;
  const parsed = AssignmentConfigSchema.safeParse({
    enabled: doc.enabled,
    defaultStrategy: doc.defaultStrategy,
    rules: doc.rules,
  });
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues.length }, 'stored assignment config is invalid');
    return DEFAULT_ASSIGNMENT_CONFIG;
  }
  return parsed.data;
}

export async function getAssignmentRules(actor: Actor): Promise<AssignmentConfigBody> {
  requirePermission(actor, 'lead:assign');
  return getAssignmentConfig();
}

export async function updateAssignmentRules(
  actor: Actor,
  body: AssignmentConfigBody,
  meta: RequestMeta,
): Promise<AssignmentConfigBody> {
  requirePermission(actor, 'settings:manage');
  // Every rule gets a stable id: it names the rule's round-robin counter.
  const rules = body.rules.map((r) => ({ ...r, id: r.id ?? randomUUID() }));
  const saved: AssignmentConfigBody = { ...body, rules };
  await AssignmentConfigModel.updateOne(
    { key: KEY },
    {
      $set: {
        enabled: saved.enabled,
        defaultStrategy: saved.defaultStrategy,
        rules: saved.rules,
        updatedBy: new Types.ObjectId(actor.id),
      },
    },
    { upsert: true },
  );
  await recordAudit(
    {
      action: 'assignment_rules.updated',
      actorId: actor.id,
      targetType: 'assignment_rules',
      targetId: KEY,
      metadata: { rules: saved.rules.length },
    },
    meta,
  );
  return saved;
}

export interface AssignmentContext {
  source: LeadSource;
  projectInterestIds: readonly string[];
}

export interface Assignee {
  ownerId: Types.ObjectId;
  teamId: Types.ObjectId | null;
  /** "rule:<name>" or "default" */
  via: string;
  strategy: AssignmentStrategy;
}

const matches = (rule: AssignmentRule, ctx: AssignmentContext): boolean => {
  if (!rule.enabled) return false;
  const { sources, projectIds } = rule.match;
  if (sources && sources.length > 0 && !sources.includes(ctx.source)) return false;
  if (
    projectIds &&
    projectIds.length > 0 &&
    !projectIds.some((p) => ctx.projectInterestIds.includes(p))
  )
    return false;
  return true;
};

interface PoolMember {
  id: Types.ObjectId;
  teamId: Types.ObjectId | null;
}

async function loadPool(rule: AssignmentRule | null): Promise<PoolMember[]> {
  const filter: Record<string, unknown> = { status: 'active' };
  if (rule && rule.agentIds.length > 0) {
    filter._id = { $in: rule.agentIds.map((i) => new Types.ObjectId(i)) };
    filter.roles = { $in: [...ASSIGNABLE_ROLES] };
  } else {
    filter.roles = 'AGENT';
  }
  if (rule?.teamId) filter.teamId = new Types.ObjectId(rule.teamId);
  const users = await UserModel.find(filter).select('_id teamId').lean();
  // Sorted by id so the round-robin order does not depend on query order.
  return users
    .map((u) => ({
      id: u._id as Types.ObjectId,
      teamId: (u.teamId as Types.ObjectId | null) ?? null,
    }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

async function nextRoundRobin(key: string): Promise<number> {
  const counter = await AssignmentCounterModel.findOneAndUpdate(
    { key },
    { $inc: { n: 1 } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  return counter?.n ?? 1;
}

async function leastLoaded(pool: PoolMember[], maxOpen: number | null): Promise<PoolMember | null> {
  const rows = await LeadModel.aggregate<{ _id: Types.ObjectId; n: number }>([
    {
      $match: {
        ownerId: { $in: pool.map((p) => p.id) },
        stage: { $nin: [...CLOSED_STAGES] },
        mergedInto: null,
      },
    },
    { $group: { _id: '$ownerId', n: { $sum: 1 } } },
  ]);
  const load = new Map(rows.map((r) => [String(r._id), r.n]));
  let best: PoolMember | null = null;
  let bestLoad = Infinity;
  for (const member of pool) {
    const n = load.get(String(member.id)) ?? 0;
    if (maxOpen !== null && n >= maxOpen) continue;
    if (n < bestLoad) {
      best = member;
      bestLoad = n;
    }
  }
  return best;
}

/**
 * Choose an owner for a new lead from the configured rules. Returns null when nobody should or can
 * be chosen (auto-assign off, a `manual` rule, or no eligible agent): the lead then waits for a manager.
 *
 *  - round_robin: a persistent counter ($inc, atomic) walks the pool in id order, so concurrent
 *    creates never pick the same slot and the spread stays within one lead per agent.
 *  - by_project : like round_robin, but only for leads interested in the rule's projects.
 *  - by_load    : the agent with the fewest open leads (ties by id), skipping agents at maxOpenLeads.
 *    Two simultaneous picks may choose the same agent; the next pick corrects the balance.
 */
export async function pickAssignee(ctx: AssignmentContext): Promise<Assignee | null> {
  const config = await getAssignmentConfig();
  if (!config.enabled) return null;
  const rule = config.rules.find((r) => matches(r, ctx)) ?? null;
  const strategy = rule?.strategy ?? config.defaultStrategy;
  if (strategy === 'manual') return null;

  const pool = await loadPool(rule);
  if (pool.length === 0) return null;

  let chosen: PoolMember | null;
  if (strategy === 'by_load') {
    chosen = await leastLoaded(pool, rule?.maxOpenLeads ?? null);
  } else {
    const n = await nextRoundRobin(`rr:${rule?.id ?? 'default'}`);
    chosen = pool[(n - 1) % pool.length] ?? null;
  }
  if (!chosen) return null;
  return {
    ownerId: chosen.id,
    teamId: chosen.teamId,
    via: rule ? `rule:${rule.name}` : 'default',
    strategy,
  };
}
