/** Managing the rules that send one source's leads to one agent (ADMIN and SALES_MANAGER). */
import { Types } from 'mongoose';
import {
  ERROR_CODES,
  SOURCE_ID_FIELD,
  SOURCE_NAME_FIELD,
  SourceRuleBodySchema,
  scopeFor,
} from '@re-crm/shared';
import type {
  KnownSource,
  Paginated,
  SourceMatchType,
  SourceRule,
  SourceRuleBody,
  UpdateSourceRuleBody,
} from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { AssignmentRuleModel } from '../models/assignment-rule.model';
import type { AssignmentRuleDoc } from '../models/assignment-rule.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadFormModel } from '../models/lead-form.model';
import { MetaFormModel } from '../models/meta-form.model';
import { UserModel } from '../models/user.model';
import type { UserDoc } from '../models/user.model';
import { ASSIGNABLE_ROLES } from './assignment.service';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { assertAssignable } from './lead.service';

const LIST: ListQueryConfig = {
  sortable: ['createdAt', 'priority', 'metaName', 'matchType'],
  filterable: {
    matchType: { type: 'enum', values: ['AD', 'ADSET', 'CAMPAIGN', 'FORM'] },
    active: { type: 'boolean' },
    agentId: { type: 'objectId' },
  },
  defaultSort: '-createdAt',
};
const MAX_SOURCES = 200;

type Row = AssignmentRuleDoc & { _id: Types.ObjectId; createdAt?: Date };
type Agent = Pick<UserDoc, 'name' | 'status' | 'roles' | 'teamId' | 'onLeaveUntil'> & {
  _id: Types.ObjectId;
};
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const target = (id: Types.ObjectId) => ({ targetType: 'assignment_rule', targetId: String(id) });

/** A manager handles the rules of their own team's people; an administrator all of them. */
function manages(actor: Actor, agent: Agent | undefined): boolean {
  if (scopeFor(actor.roles) === 'all') return true;
  if (!agent) return false;
  return (
    String(agent._id) === actor.id ||
    (actor.teamId !== null && String(agent.teamId ?? '') === actor.teamId)
  );
}

function stateOf(a: Agent | undefined): NonNullable<SourceRule['agentState']> {
  const takesLeads = a?.roles.some((r) => (ASSIGNABLE_ROLES as readonly string[]).includes(r));
  if (!a || a.status !== 'active' || !takesLeads) return 'unavailable';
  return a.onLeaveUntil && a.onLeaveUntil > new Date() ? 'on_leave' : 'available';
}

function toRule(actor: Actor, r: Row, agent: Agent | undefined): SourceRule {
  const mine = manages(actor, agent);
  return {
    id: String(r._id),
    matchType: r.matchType,
    metaId: r.metaId,
    metaName: r.metaName,
    agentId: String(r.agentId),
    agentName: mine ? (agent?.name ?? null) : null,
    agentState: mine ? stateOf(agent) : null,
    priority: r.priority,
    active: r.active,
    fallback: r.fallback,
    validFrom: iso(r.validFrom),
    validTo: iso(r.validTo),
    createdBy: r.createdBy ? String(r.createdBy) : null,
    createdAt: (r.createdAt ?? new Date(0)).toISOString(),
    canEdit: mine,
  };
}

const findAgent = (id: Types.ObjectId) =>
  UserModel.findById(id).lean() as unknown as Promise<Agent | null>;

/**
 * Every rule is listed, also those of other teams: they decide who gets a lead, so a manager must
 * be able to see that a source is taken. The other team's agent is not named.
 */
export async function listSourceRules(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<SourceRule>> {
  requirePermission(actor, 'lead:assign');
  const page = await paginate<AssignmentRuleDoc>(AssignmentRuleModel, buildListQuery(params, LIST));
  const rows = page.items as Row[];
  const agents = (await UserModel.find({
    _id: { $in: rows.map((r) => r.agentId) },
  }).lean()) as unknown as Agent[];
  const byId = new Map(agents.map((a) => [String(a._id), a]));
  return { ...page, items: rows.map((r) => toRule(actor, r, byId.get(String(r.agentId)))) };
}

const latestTouch = async (matchType: SourceMatchType, metaId: string) =>
  (
    await LeadAttributionModel.findOne({ [`firstTouch.${SOURCE_ID_FIELD[matchType]}`]: metaId })
      .sort({ createdAt: -1 })
      .select('firstTouch')
      .lean()
  )?.firstTouch;

/** What the CRM calls this source, if it has seen it. */
async function knownName(matchType: SourceMatchType, metaId: string): Promise<string | null> {
  if (matchType === 'FORM') {
    const form =
      (await LeadFormModel.findOne({ formKey: metaId }).select('name').lean()) ??
      (await MetaFormModel.findOne({ formId: metaId }).select('name').lean());
    if (form?.name) return form.name;
  }
  return (await latestTouch(matchType, metaId))?.[SOURCE_NAME_FIELD[matchType]] ?? null;
}

const toDoc = (b: SourceRuleBody) => ({
  ...b,
  agentId: new Types.ObjectId(b.agentId),
  validFrom: b.validFrom ? new Date(b.validFrom) : null,
  validTo: b.validTo ? new Date(b.validTo) : null,
});

export async function createSourceRule(
  actor: Actor,
  body: SourceRuleBody,
  meta: RequestMeta,
): Promise<SourceRule> {
  requirePermission(actor, 'lead:assign');
  await assertAssignable(actor, body.agentId);
  const metaName = body.metaName ?? (await knownName(body.matchType, body.metaId));
  const me = new Types.ObjectId(actor.id);
  const rule = await withTransaction(async (tx) => {
    const [made] = await AssignmentRuleModel.create(
      [{ ...toDoc(body), metaName, createdBy: me, updatedBy: me }],
      { session: tx.session, ordered: true },
    );
    if (!made) throw new Error('rule not created');
    await recordAudit(
      {
        action: 'assignment_rule.created',
        actorId: actor.id,
        ...target(made._id),
        metadata: {
          matchType: body.matchType,
          metaId: body.metaId,
          agentId: body.agentId,
          priority: body.priority,
          active: body.active,
          fallback: body.fallback,
        },
      },
      meta,
      tx.session,
    );
    return made as unknown as Row;
  });
  return toRule(actor, rule, (await findAgent(rule.agentId)) ?? undefined);
}

/** Load a rule to change it. A manager cannot touch the rule of another team's agent. */
async function loadManaged(actor: Actor, id: string) {
  const rule = Types.ObjectId.isValid(id) ? await AssignmentRuleModel.findById(id) : null;
  if (!rule) throw new NotFoundError('Rule not found');
  if (!manages(actor, (await findAgent(rule.agentId)) ?? undefined))
    throw new ForbiddenError('This rule belongs to another team');
  return rule;
}

export async function updateSourceRule(
  actor: Actor,
  id: string,
  body: UpdateSourceRuleBody,
  meta: RequestMeta,
): Promise<SourceRule> {
  requirePermission(actor, 'lead:assign');
  const rule = await loadManaged(actor, id);
  const before = {
    matchType: rule.matchType,
    metaId: rule.metaId,
    metaName: rule.metaName,
    agentId: String(rule.agentId),
    priority: rule.priority,
    active: rule.active,
    fallback: rule.fallback,
    validFrom: iso(rule.validFrom),
    validTo: iso(rule.validTo),
  };
  // The rules for a whole rule apply to the combination, not only to what was sent.
  const next = SourceRuleBodySchema.parse({ ...before, ...body });
  // Only a new agent is checked: a rule whose agent left must still be editable.
  if (next.agentId !== before.agentId) await assertAssignable(actor, next.agentId);
  const moved = next.matchType !== before.matchType || next.metaId !== before.metaId;
  if (!next.metaName || (moved && body.metaName === undefined))
    next.metaName = await knownName(next.matchType, next.metaId);

  await withTransaction(async (tx) => {
    // The version guards against two people editing at once: the second gets a conflict.
    const { matchedCount } = await AssignmentRuleModel.updateOne(
      { _id: rule._id, __v: rule.__v },
      { $set: { ...toDoc(next), updatedBy: new Types.ObjectId(actor.id) }, $inc: { __v: 1 } },
      { session: tx.session },
    );
    if (matchedCount === 0)
      throw new ConflictError('The rule was changed by someone else', {
        code: ERROR_CODES.VERSION_CONFLICT,
      });
    await recordAudit(
      {
        action: 'assignment_rule.updated',
        actorId: actor.id,
        ...target(rule._id),
        metadata: {
          fields: Object.keys(body),
          matchType: next.matchType,
          metaId: next.metaId,
          active: next.active,
          fromAgentId: before.agentId,
          agentId: next.agentId,
        },
      },
      meta,
      tx.session,
    );
  });
  const saved = (await AssignmentRuleModel.findById(rule._id).lean()) as Row | null;
  if (!saved) throw new NotFoundError('Rule not found');
  return toRule(actor, saved, (await findAgent(saved.agentId)) ?? undefined);
}

export async function deleteSourceRule(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'lead:assign');
  const rule = await loadManaged(actor, id);
  await withTransaction(async (tx) => {
    const { matchedCount } = await AssignmentRuleModel.updateOne(
      { _id: rule._id },
      { $set: { deletedAt: new Date(), deletedBy: new Types.ObjectId(actor.id), active: false } },
      { session: tx.session },
    );
    if (matchedCount === 0) throw new NotFoundError('Rule not found');
    await recordAudit(
      {
        action: 'assignment_rule.deleted',
        actorId: actor.id,
        ...target(rule._id),
        metadata: {
          matchType: rule.matchType,
          metaId: rule.metaId,
          agentId: String(rule.agentId),
        },
      },
      meta,
      tx.session,
    );
  });
}

/**
 * What a rule can be made for: every ad, ad set, campaign or form that has sent a lead, newest
 * first, plus the forms the CRM knows. A campaign sync can be added here later.
 */
export async function listKnownSources(
  actor: Actor,
  matchType: SourceMatchType,
): Promise<KnownSource[]> {
  requirePermission(actor, 'lead:assign');
  const id = `firstTouch.${SOURCE_ID_FIELD[matchType]}`;
  const seen = await LeadAttributionModel.aggregate<KnownSource>([
    { $match: { [id]: { $type: 'string' } } },
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: `$${id}`,
        name: { $last: `$firstTouch.${SOURCE_NAME_FIELD[matchType]}` },
        campaignName: { $last: '$firstTouch.campaignName' },
        at: { $last: '$createdAt' },
      },
    },
    { $sort: { at: -1, _id: 1 } },
    { $limit: MAX_SOURCES },
    {
      $project: {
        _id: 0,
        metaId: '$_id',
        name: { $ifNull: ['$name', null] },
        campaignName: { $ifNull: ['$campaignName', null] },
      },
    },
  ]);
  if (matchType === 'CAMPAIGN') return seen.map((s) => ({ ...s, campaignName: null }));
  if (matchType !== 'FORM') return seen;

  const [meta, website] = await Promise.all([
    MetaFormModel.find({}).sort({ createdAt: -1 }).limit(MAX_SOURCES).select('formId name').lean(),
    LeadFormModel.find({}).sort({ createdAt: -1 }).limit(MAX_SOURCES).select('formKey name').lean(),
  ]);
  const forms = new Map<string, KnownSource>();
  const add = (metaId: string, name: string | null) =>
    forms.set(metaId, {
      metaId,
      name: name ?? forms.get(metaId)?.name ?? null,
      campaignName: null,
    });
  for (const s of seen) add(s.metaId, s.name);
  for (const f of meta) add(f.formId, f.name);
  for (const f of website) add(f.formKey, f.name);
  return [...forms.values()];
}
