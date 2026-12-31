import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import {
  ERROR_CODES,
  hasPermission,
  normalizePhone,
  scopeFor,
  CLOSED_STAGES,
  LEAD_SOURCES,
} from '@re-crm/shared';
import type {
  CreateLeadBody,
  CreateLeadResult,
  Lead,
  LeadDetail,
  Paginated,
  UpdateLeadBody,
} from '@re-crm/shared';
import { createDomainEvent } from '../events/domain-event';
import { publishDomainEvent } from '../events/outbox';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadFilterModel } from '../models/lead-filter.model';
import { LeadModel } from '../models/lead.model';
import type { LeadDoc } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { UserModel } from '../models/user.model';
import { decideOwner, recordDecisions } from './assignment-engine';
import type { OwnerDecision } from './assignment-engine';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { leadScopeFilter, loadLead } from './lead-access';
import type { LeadRow } from './lead-access';
import { leadDestinations, isMetaLead } from './lead-events';
import { toAttribution, toLead, toStageHistory } from './lead-mapper';
import { buildTouch, mergeDuplicateSubmission, metaImportKey } from './lead-merge';
import type { CaptureCaller, ExternalLead } from './lead-merge';
import { getPipelineConfig } from './pipeline.service';

const STAGES = [
  'new',
  'contacted',
  'qualified',
  'site_visit_scheduled',
  'site_visit_done',
  'negotiation',
  'booking',
  'sold',
  'lost',
  'nurture',
] as const;

export const LEAD_LIST_CONFIG: ListQueryConfig = {
  sortable: [
    'createdAt',
    'updatedAt',
    'name',
    'score',
    'nextFollowUpAt',
    'lastActivityAt',
    'stageEnteredAt',
  ],
  filterable: {
    stage: { type: 'enum', values: STAGES },
    source: {
      type: 'enum',
      values: [...LEAD_SOURCES],
    },
    ownerId: { type: 'objectId' },
    teamId: { type: 'objectId' },
    score: { type: 'number', ops: ['eq', 'gte', 'lte'] },
    createdAt: { type: 'date', ops: ['gte', 'lte'] },
    nextFollowUpAt: { type: 'date', ops: ['gte', 'lte'] },
    lastActivityAt: { type: 'date', ops: ['gte', 'lte'] },
    tags: { type: 'string' },
    projectInterestIds: { type: 'objectId' },
    phoneVerified: { type: 'boolean' },
    purpose: { type: 'enum', values: ['own_use', 'investment', 'rental', 'other'] },
    paymentMode: {
      type: 'enum',
      values: ['cash', 'bank_loan', 'installment', 'mixed', 'unknown'],
    },
    lostReason: {
      type: 'enum',
      values: [
        'not_interested',
        'budget',
        'location',
        'bought_elsewhere',
        'no_response',
        'invalid_contact',
        'duplicate',
        'spam',
        'timing',
        'other',
      ],
    },
    budgetMin: { type: 'number', ops: ['gte', 'lte'] },
    budgetMax: { type: 'number', ops: ['gte', 'lte'] },
  },
  defaultSort: '-createdAt',
  maxPageSize: 100,
};

/** Query parameters the lead list handles itself, before the generic list parser sees the rest. */
const SPECIAL_PARAMS = ['search', 'unassigned', 'savedFilterId'] as const;

const oid = (id: string) => new Types.ObjectId(id);
const nameKeyOf = (name: string) => name.trim().toLowerCase();
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDuplicateKeyError = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
const target = (id: string) => ({ targetType: 'lead', targetId: id });

// ---- assignee validation -----------------------------------------------------------------------
export interface ValidAssignee {
  ownerId: Types.ObjectId;
  teamId: Types.ObjectId | null;
}

/**
 * Check that `userId` can own leads on the actor's behalf: an active agent or sales manager. A
 * manager with team scope may only assign inside their own team.
 */
export async function assertAssignable(actor: Actor, userId: string): Promise<ValidAssignee> {
  const user = Types.ObjectId.isValid(userId) ? await UserModel.findById(userId).lean() : null;
  const bad = (reason: string): never => {
    throw new ValidationError('That person cannot be given leads', {
      code: ERROR_CODES.INVALID_ASSIGNEE,
      details: [{ path: 'ownerId', code: reason }],
    });
  };
  if (!user) return bad('not_found');
  if (user.status !== 'active') return bad('inactive');
  if (!user.roles.some((r) => r === 'AGENT' || r === 'SALES_MANAGER')) return bad('role');
  if (scopeFor(actor.roles) !== 'all') {
    const sameTeam = actor.teamId !== null && String(user.teamId ?? '') === actor.teamId;
    if (String(user._id) !== actor.id && !sameTeam) return bad('other_team');
  }
  return {
    ownerId: user._id as Types.ObjectId,
    teamId: (user.teamId as Types.ObjectId | null) ?? null,
  };
}

// ---- create ------------------------------------------------------------------------------------
async function findByPhones(keys: string[]) {
  return LeadModel.findOne({ phoneKeys: { $in: keys }, mergedInto: null }).select('_id');
}

async function chooseOwner(actor: Actor, input: CreateLeadBody): Promise<OwnerDecision | null> {
  if (input.ownerId) {
    requirePermission(actor, 'lead:assign');
    const a = await assertAssignable(actor, input.ownerId);
    return { ...a, via: 'manual' };
  }
  // An agent who enters a lead keeps it. Everyone else goes through the assignment rules.
  const agentOnly = actor.roles.includes('AGENT') && !hasPermission(actor.roles, 'lead:assign');
  if (agentOnly) {
    return {
      ownerId: oid(actor.id),
      teamId: actor.teamId ? oid(actor.teamId) : null,
      via: 'creator',
    };
  }
  if (!input.autoAssign) return null;
  return decideOwner(
    { source: input.source, projectInterestIds: input.projectInterestIds ?? [] },
    input.attribution,
  );
}

export interface CreateLeadCoreOptions {
  /** Decides the owner. Called once per attempt that actually creates. */
  resolveOwner: () => Promise<OwnerDecision | null>;
  /** Free text from the person (a form message), kept as a note on the lead. */
  note?: string | null;
  /** Set for a lead that comes from Meta: its id, its own time and the unmapped answers. */
  external?: ExternalLead;
}

/**
 * Create a lead, or merge into the existing one when the phone is already known (see
 * `mergeDuplicateSubmission`). Two requests with the same phone at the same moment: the unique
 * index lets exactly one create; the other lands here as a duplicate and is merged.
 */
export async function createLead(
  actor: Actor,
  input: CreateLeadBody,
  meta: RequestMeta,
): Promise<CreateLeadResult> {
  requirePermission(actor, 'lead:create');
  // leadId stays inside: the caller may not be allowed to know which lead it was merged into.
  const { lead, duplicate } = await createLeadCore(
    { actorId: actor.id, viewer: actor },
    input,
    meta,
    { resolveOwner: () => chooseOwner(actor, input) },
  );
  return { lead, duplicate };
}

/**
 * The create/merge engine behind `createLead`, also used by public forms (no user) and imports.
 * It does no permission check: the caller has already authorised the capture in its own way.
 */
export async function createLeadCore(
  who: CaptureCaller,
  input: CreateLeadBody,
  meta: RequestMeta,
  options: CreateLeadCoreOptions,
): Promise<CreateLeadResult & { leadId: string }> {
  const { external } = options;
  const keys = input.phones.map((p) => p.e164);
  const primary = input.phones.find((p) => p.primary) ?? input.phones[0];
  if (!primary) throw new ValidationError('At least one phone is required');

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await findByPhones(keys);
    if (existing) {
      const merged = await mergeDuplicateSubmission(who, existing._id, input, meta, {
        note: options.note ?? null,
        ...(external ? { external } : {}),
      });
      if (merged) return { ...merged, duplicate: true };
      continue; // the lead disappeared or was merged while we looked: start over
    }

    const owner = await options.resolveOwner();
    try {
      return await withTransaction(async (tx) => {
        const now = new Date();
        const at = external?.occurredAt ?? now;
        const [lead] = await LeadModel.create(
          [
            {
              name: input.name,
              nameKey: nameKeyOf(input.name),
              phones: input.phones.map((p) => ({
                e164: p.e164,
                primary: p.e164 === primary.e164,
                suspicious: p.suspicious,
                verified: false,
              })),
              primaryPhone: primary.e164,
              phoneKeys: keys,
              emails: input.emails,
              source: input.source,
              sourceDetail: input.sourceDetail ?? null,
              stage: 'new',
              stageEnteredAt: now,
              ownerId: owner?.ownerId ?? null,
              teamId: owner?.teamId ?? null,
              assignedAt: owner?.ownerId ? now : null,
              projectInterestIds: (input.projectInterestIds ?? []).map(oid),
              budgetMin: input.budgetMin ?? null,
              budgetMax: input.budgetMax ?? null,
              locationPreference: input.locationPreference ?? null,
              flatSize: input.flatSize ?? null,
              purpose: input.purpose ?? null,
              timeline: input.timeline ?? null,
              paymentMode: input.paymentMode ?? null,
              tags: input.tags ?? [],
              consent: input.consent
                ? {
                    marketing: input.consent.marketing ?? false,
                    whatsapp: input.consent.whatsapp ?? false,
                    timestamp: at,
                    source: input.consent.source ?? null,
                    formId: external?.formId ?? null,
                  }
                : {
                    marketing: false,
                    whatsapp: false,
                    timestamp: null,
                    source: null,
                    formId: null,
                  },
              nextFollowUpAt: input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null,
              createdBy: who.actorId ? oid(who.actorId) : null,
              ...(external
                ? {
                    metaLeadId: external.metaLeadId,
                    importKeys: [metaImportKey(external.metaLeadId)],
                    extraAnswers: external.extraAnswers,
                    createdAt: external.occurredAt,
                  }
                : {}),
            },
          ],
          { session: tx.session, ordered: true },
        );
        if (!lead) throw new Error('lead not created');
        const touch = buildTouch(input.source, input.attribution, at);
        await LeadAttributionModel.create(
          [{ leadId: lead._id, firstTouch: touch, lastTouch: touch, touchpoints: [touch] }],
          { session: tx.session, ordered: true },
        );
        await StageHistoryModel.create(
          [
            {
              leadId: lead._id,
              from: null,
              to: 'new',
              actorId: who.actorId ? oid(who.actorId) : null,
              at: now,
              durationMs: null,
              lostReason: null,
              note: null,
            },
          ],
          { session: tx.session, ordered: true },
        );
        if (options.note)
          await LeadActivityModel.create(
            [
              {
                leadId: lead._id,
                type: 'note',
                summary: options.note.slice(0, 2000),
                occurredAt: now,
                actorId: null,
                system: false,
              },
            ],
            { session: tx.session, ordered: true },
          );
        await recordAudit(
          {
            action: 'lead.created',
            actorId: who.actorId,
            ...target(String(lead._id)),
            metadata: {
              source: input.source,
              assigned: Boolean(owner?.ownerId),
              via: owner?.via ?? 'none',
              suspiciousPhone: input.phones.some((p) => p.suspicious),
            },
          },
          meta,
          tx.session,
        );
        await recordDecisions(
          [{ leadId: lead._id, decision: owner }],
          who.actorId,
          meta,
          tx.session,
        );
        await publishDomainEvent(
          tx,
          createDomainEvent({
            type: 'lead.created',
            aggregateType: 'lead',
            aggregateId: String(lead._id),
            payload: { leadId: String(lead._id), source: input.source },
            ...(who.actorId ? { actorId: who.actorId } : {}),
            correlationId: meta.requestId,
          }),
          {
            destinations: leadDestinations({
              consentMarketing: lead.consent.marketing,
              isMetaLead: await isMetaLead(lead, tx.session),
            }),
          },
        );
        return {
          lead: who.viewer ? toLead(lead) : null,
          leadId: String(lead._id),
          duplicate: false,
        };
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) continue; // lost the race: the winner exists now, merge into it
      throw err;
    }
  }
  throw new ConflictError('Could not create the lead because of heavy concurrent changes. Retry.', {
    code: ERROR_CODES.CONFLICT,
  });
}

// ---- list / detail -----------------------------------------------------------------------------
function searchFilter(raw: string | null): Record<string, unknown> | null {
  const q = raw?.trim() ?? '';
  if (q === '') return null;
  if (q.length > 100)
    throw new ValidationError('Invalid list query', {
      details: [{ path: 'search', message: 'too long' }],
    });
  if (q.includes('@')) return { emails: q.toLowerCase() };
  if (/^[+\d০-৯][\d০-৯\s().+-]*$/.test(q)) {
    const phone = normalizePhone(q);
    // A phone-looking search that is not a valid number matches nothing.
    return phone.valid ? { phoneKeys: phone.e164 } : { _id: { $in: [] } };
  }
  return { nameKey: { $regex: `^${escapeRegex(nameKeyOf(q))}` } };
}

export async function listLeads(actor: Actor, params: URLSearchParams): Promise<Paginated<Lead>> {
  requirePermission(actor, 'lead:read');

  // A saved filter is the starting point; whatever the request also says wins.
  let effective = params;
  const savedId = params.get('savedFilterId');
  if (savedId) {
    const saved = Types.ObjectId.isValid(savedId)
      ? await LeadFilterModel.findOne({ _id: savedId, ownerId: oid(actor.id) }).lean()
      : null;
    if (!saved) throw new NotFoundError('Saved filter not found');
    effective = new URLSearchParams(saved.query);
    for (const key of new Set(params.keys())) {
      if (key === 'savedFilterId') continue;
      effective.delete(key);
      for (const v of params.getAll(key)) effective.append(key, v);
    }
  }

  const search = searchFilter(effective.get('search'));
  const unassigned = effective.get('unassigned') === 'true';
  const rest = new URLSearchParams();
  for (const [k, v] of effective)
    if (!(SPECIAL_PARAMS as readonly string[]).includes(k)) rest.append(k, v);

  const query = buildListQuery(rest, LEAD_LIST_CONFIG);
  const base = {
    $and: [
      leadScopeFilter(actor),
      { mergedInto: null },
      ...(search ? [search] : []),
      ...(unassigned ? [{ ownerId: null }] : []),
    ],
  };
  const page = await paginate<LeadDoc>(LeadModel, query, base);
  return { ...page, items: (page.items as LeadRow[]).map(toLead) };
}

export async function getLead(actor: Actor, id: string): Promise<LeadDetail> {
  requirePermission(actor, 'lead:read');
  const lead = await loadLead(actor, id);
  const [attribution, history, pipeline] = await Promise.all([
    LeadAttributionModel.findOne({ leadId: lead._id }),
    StageHistoryModel.find({ leadId: lead._id }).sort({ at: 1, _id: 1 }).limit(200),
    getPipelineConfig(),
  ]);
  const sla = pipeline.stages.find((s) => s.key === lead.stage)?.slaMinutes ?? null;
  const dueAt = sla ? new Date(lead.stageEnteredAt.getTime() + sla * 60_000) : null;
  const open = !CLOSED_STAGES.includes(lead.stage);
  return {
    lead: toLead(lead),
    attribution: attribution ? toAttribution(attribution) : null,
    stageHistory: history.map(toStageHistory),
    slaDueAt: dueAt ? dueAt.toISOString() : null,
    slaBreached: open && dueAt !== null && dueAt.getTime() < Date.now(),
  };
}

// ---- update / delete ---------------------------------------------------------------------------
async function assertPhonesFree(
  leadId: Types.ObjectId,
  keys: string[],
  session: ClientSession,
): Promise<void> {
  const clash = await LeadModel.exists({
    _id: { $ne: leadId },
    mergedInto: null,
    phoneKeys: { $in: keys },
  }).session(session);
  if (clash)
    throw new ConflictError('Another lead already uses one of these phone numbers', {
      code: ERROR_CODES.DUPLICATE_LEAD,
    });
}

export async function updateLead(
  actor: Actor,
  id: string,
  input: UpdateLeadBody,
  meta: RequestMeta,
): Promise<Lead> {
  requirePermission(actor, 'lead:update');
  return withTransaction(async (tx) => {
    const lead = await loadLead(actor, id, tx.session);
    if (lead.mergedInto)
      throw new ConflictError('This lead was merged into another one', {
        code: ERROR_CODES.LEAD_MERGED,
      });
    const now = new Date();
    const changed: string[] = [];

    const simple = [
      'sourceDetail',
      'score',
      'budgetMin',
      'budgetMax',
      'locationPreference',
      'flatSize',
      'purpose',
      'timeline',
      'paymentMode',
      'emails',
      'tags',
    ] as const;
    for (const key of simple) {
      if (input[key] !== undefined) {
        lead.set(key, input[key]);
        changed.push(key);
      }
    }
    if (input.name !== undefined) {
      lead.name = input.name;
      lead.nameKey = nameKeyOf(input.name);
      changed.push('name');
    }
    if (input.projectInterestIds !== undefined) {
      lead.projectInterestIds = input.projectInterestIds.map(oid);
      changed.push('projectInterestIds');
    }
    if (input.nextFollowUpAt !== undefined) {
      lead.nextFollowUpAt = input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null;
      changed.push('nextFollowUpAt');
    }
    if (lead.budgetMin != null && lead.budgetMax != null && lead.budgetMin > lead.budgetMax)
      throw new ValidationError('budgetMin must not exceed budgetMax', {
        details: [{ path: 'budgetMax', code: 'range_order' }],
      });
    if (input.consent) {
      lead.consent.marketing = input.consent.marketing ?? lead.consent.marketing;
      lead.consent.whatsapp = input.consent.whatsapp ?? lead.consent.whatsapp;
      lead.consent.timestamp = now;
      if (input.consent.source) lead.consent.formId = null; // stated anew, somewhere else
      lead.consent.source = input.consent.source ?? lead.consent.source ?? 'manual_update';
      changed.push('consent');
    }
    if (input.phones) {
      const keys = input.phones.map((p) => p.e164);
      await assertPhonesFree(lead._id, keys, tx.session);
      const primary = input.phones.find((p) => p.primary) ?? input.phones[0];
      if (!primary) throw new ValidationError('At least one phone is required');
      const before = new Map(lead.phones.map((p) => [p.e164, p.verified]));
      lead.phones = input.phones.map((p) => ({
        e164: p.e164,
        primary: p.e164 === primary.e164,
        suspicious: p.suspicious,
        verified: before.get(p.e164) ?? false,
      }));
      lead.phoneKeys = keys;
      lead.primaryPhone = primary.e164;
      lead.phoneVerified = before.get(primary.e164) ?? false;
      changed.push('phones');
    }

    await lead.save({ session: tx.session });
    await recordAudit(
      {
        action: 'lead.updated',
        actorId: actor.id,
        ...target(String(lead._id)),
        metadata: { fields: changed },
      },
      meta,
      tx.session,
    );
    return toLead(lead);
  });
}

export async function deleteLead(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'lead:delete');
  await withTransaction(async (tx) => {
    const lead = await loadLead(actor, id, tx.session);
    await lead.softDelete(oid(actor.id));
    await recordAudit(
      { action: 'lead.deleted', actorId: actor.id, ...target(String(lead._id)) },
      meta,
      tx.session,
    );
  });
}
