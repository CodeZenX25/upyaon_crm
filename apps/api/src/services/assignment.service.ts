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
  /** A rule that belongs to one capture form. It replaces the global rules for that form's leads. */
  formRule?: { formKey: string; strategy: 'round_robin' | 'by_load'; agentIds: readonly string[] };
}

export interface Assignee {
  ownerId: Types.ObjectId;
  teamId: Types.ObjectId | null;
  /** "rule:<name>" or "default" */
  via: string;
  strategy: AssignmentStrategy;
  /** null = no rule matched and the default strategy chose. */
  ruleId: string | null;
}

/** Automatic assignment skips people who are away. Someone can still give them a lead by hand. */
export const notOnLeave = (now = new Date()) => ({
  $or: [{ onLeaveUntil: null }, { onLeaveUntil: { $lte: now } }],
});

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

export interface PoolMember {
  id: Types.ObjectId;
  teamId: Types.ObjectId | null;
}

async function loadPool(rule: AssignmentRule | null): Promise<PoolMember[]> {
  const filter: Record<string, unknown> = {};
  if (rule && rule.agentIds.length > 0) {
    filter._id = { $in: rule.agentIds.map((i) => new Types.ObjectId(i)) };
    filter.roles = { $in: [...ASSIGNABLE_ROLES] };
  } else {
    filter.roles = 'AGENT';
  }
  if (rule?.teamId) filter.teamId = new Types.ObjectId(rule.teamId);
  return findPool(filter);
}

/** Active people who are at work and match `filter`. */
export async function findPool(filter: Record<string, unknown>): Promise<PoolMember[]> {
  const users = await UserModel.find({ $and: [filter, { status: 'active' }, notOnLeave()] })
    .select('_id teamId')
    .lean();
  // Sorted by id so the round-robin order does not depend on query order.
  return users
    .map((u) => ({
      id: u._id as Types.ObjectId,
      teamId: (u.teamId as Types.ObjectId | null) ?? null,
    }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

async function loadCounts(pool: PoolMember[]): Promise<Map<string, number>> {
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
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/** The member with the fewest open leads (ties: first in id order) who is under the cap. */
function lightest(
  pool: PoolMember[],
  load: Map<string, number>,
  maxOpen: number | null,
): PoolMember | null {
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

interface Resolved {
  rule: AssignmentRule | null;
  strategy: AssignmentStrategy;
  /** Counter key for round robin. */
  counterKey: string;
  via: string;
}

async function resolve(ctx: AssignmentContext): Promise<Resolved | null> {
  if (ctx.formRule) {
    const fr = ctx.formRule;
    const rule: AssignmentRule = {
      id: `form:${fr.formKey}`,
      name: 'form',
      enabled: true,
      strategy: fr.strategy,
      match: {},
      agentIds: [...fr.agentIds],
      teamId: null,
      maxOpenLeads: null,
    } as AssignmentRule;
    return { rule, strategy: fr.strategy, counterKey: `rr:form:${fr.formKey}`, via: 'form' };
  }
  const config = await getAssignmentConfig();
  if (!config.enabled) return null;
  const rule = config.rules.find((r) => matches(r, ctx)) ?? null;
  const strategy = rule?.strategy ?? config.defaultStrategy;
  if (strategy === 'manual') return null;
  return {
    rule,
    strategy,
    counterKey: `rr:${rule?.id ?? 'default'}`,
    via: rule ? `rule:${rule.name}` : 'default',
  };
}

/**
 * Choose owners for `count` new leads at once (an import). Round robin reserves `count` counter slots
 * with ONE atomic $inc, by_load reads the loads once and balances greedily in memory. Entries are
 * null when nobody can be chosen.
 */
export async function pickAssignees(
  ctx: AssignmentContext,
  count: number,
): Promise<Array<Assignee | null>> {
  const none = () => Array.from({ length: count }, () => null);
  if (count <= 0) return [];
  const r = await resolve(ctx);
  if (!r) return none();
  const pool = await loadPool(r.rule);
  if (pool.length === 0) return none();
  const make = (m: PoolMember): Assignee => ({
    ownerId: m.id,
    teamId: m.teamId,
    via: r.via,
    strategy: r.strategy,
    ruleId: r.rule?.id ?? null,
  });
  if (r.strategy === 'by_load') {
    const load = await loadCounts(pool);
    const out: Array<Assignee | null> = [];
    for (let i = 0; i < count; i += 1) {
      const m = lightest(pool, load, r.rule?.maxOpenLeads ?? null);
      if (!m) out.push(null);
      else {
        load.set(String(m.id), (load.get(String(m.id)) ?? 0) + 1);
        out.push(make(m));
      }
    }
    return out;
  }
  return (await takeTurns(r.counterKey, pool, count)).map(make);
}

/** The next `count` members in round-robin order. The counter moves once, atomically. */
export async function takeTurns(
  key: string,
  pool: PoolMember[],
  count: number,
): Promise<PoolMember[]> {
  const counter = await AssignmentCounterModel.findOneAndUpdate(
    { key },
    { $inc: { n: count } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  const first = (counter?.n ?? count) - count;
  return Array.from({ length: count }, (_, i) => pool[(first + i) % pool.length] as PoolMember);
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
 *  - a form rule (`ctx.formRule`) replaces all of the above for that form's leads.
 */
export async function pickAssignee(ctx: AssignmentContext): Promise<Assignee | null> {
  const [one] = await pickAssignees(ctx, 1);
  return one ?? null;
}
