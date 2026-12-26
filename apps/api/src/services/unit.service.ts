import { Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { ERROR_CODES, canTransition, hasPermission, normalizeUnitNo } from '@re-crm/shared';
import type {
  ChangeUnitStatusBody,
  CreateUnitBody,
  HoldUnitBody,
  Paginated,
  Unit,
  UnitStatus,
  UpdateUnitBody,
} from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { BlockModel } from '../models/block.model';
import { UnitModel } from '../models/unit.model';
import type { UnitDoc } from '../models/unit.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { toUnit } from './inventory.mapper';
import { assertProjectExists } from './project.service';

export const UNIT_LIST_CONFIG: ListQueryConfig = {
  sortable: ['floor', 'unitNo', 'price', 'sizeSqft', 'bedrooms', 'status', 'createdAt'],
  filterable: {
    status: { type: 'enum', values: ['AVAILABLE', 'HELD', 'BOOKED', 'SOLD'] },
    blockId: { type: 'objectId' },
    unitType: {
      type: 'enum',
      values: ['APARTMENT', 'DUPLEX', 'PENTHOUSE', 'STUDIO', 'SHOP', 'OFFICE', 'PLOT'],
    },
    facing: { type: 'enum', values: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] },
    bedrooms: { type: 'number', ops: ['eq', 'in', 'gte', 'lte'] },
    floor: { type: 'number', ops: ['eq', 'in', 'gte', 'lte'] },
    price: { type: 'number', ops: ['gte', 'lte'] },
    sizeSqft: { type: 'number', ops: ['gte', 'lte'] },
  },
  defaultSort: 'floor,unitNo',
  maxPageSize: 200,
};

const oid = (id: string) => new Types.ObjectId(id);
const target = (id: string) => ({ targetType: 'unit', targetId: id });
type UnitRow = UnitDoc & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };

const CLEAR_HOLD = { holdBy: null, holdUntil: null } as const;

async function assertBlockInProject(
  blockId: string | null | undefined,
  projectId: Types.ObjectId,
  session?: ClientSession,
): Promise<void> {
  if (!blockId) return;
  const ok = await BlockModel.exists({ _id: oid(blockId), projectId }).session(session ?? null);
  if (!ok)
    throw new ValidationError('Block does not belong to this project', {
      details: [{ path: 'blockId', code: 'invalid_reference' }],
    });
}

export async function listUnits(
  actor: Actor,
  projectId: string,
  params: URLSearchParams,
): Promise<Paginated<Unit>> {
  requirePermission(actor, 'inventory:read');
  await assertProjectExists(projectId);
  const query = buildListQuery(params, UNIT_LIST_CONFIG);
  const page = await paginate<UnitDoc>(UnitModel, query, { projectId: oid(projectId) });
  return { ...page, items: (page.items as UnitRow[]).map(toUnit) };
}

export async function getUnit(actor: Actor, id: string): Promise<Unit> {
  requirePermission(actor, 'inventory:read');
  const unit = await UnitModel.findById(id);
  if (!unit) throw new NotFoundError('Unit not found');
  return toUnit(unit);
}

export async function createUnit(
  actor: Actor,
  projectId: string,
  input: CreateUnitBody,
  meta: RequestMeta,
): Promise<Unit> {
  requirePermission(actor, 'inventory:manage');
  await assertProjectExists(projectId);
  return withTransaction(async (tx) => {
    await assertBlockInProject(input.blockId, oid(projectId), tx.session);
    const [unit] = await UnitModel.create(
      [
        {
          projectId: oid(projectId),
          blockId: input.blockId ? oid(input.blockId) : null,
          unitNo: input.unitNo,
          unitNoKey: normalizeUnitNo(input.unitNo),
          unitType: input.unitType,
          floor: input.floor,
          sizeSqft: input.sizeSqft,
          bedrooms: input.bedrooms,
          facing: input.facing ?? null,
          price: input.price,
          status: 'AVAILABLE',
        },
      ],
      { session: tx.session, ordered: true },
    );
    if (!unit) throw new Error('unit not created');
    await recordAudit(
      {
        action: 'unit.created',
        actorId: actor.id,
        ...target(String(unit._id)),
        metadata: { projectId },
      },
      meta,
      tx.session,
    );
    return toUnit(unit);
  });
}

/** SOLD units are frozen. Everything else may be corrected (status itself never is). */
export async function updateUnit(
  actor: Actor,
  id: string,
  input: UpdateUnitBody,
  meta: RequestMeta,
): Promise<Unit> {
  requirePermission(actor, 'inventory:manage');
  return withTransaction(async (tx) => {
    const current = await UnitModel.findById(id).session(tx.session);
    if (!current) throw new NotFoundError('Unit not found');
    if (input.blockId !== undefined)
      await assertBlockInProject(input.blockId, current.projectId, tx.session);

    const patch: Record<string, unknown> = {};
    if (input.unitNo !== undefined) {
      patch.unitNo = input.unitNo;
      patch.unitNoKey = normalizeUnitNo(input.unitNo);
    }
    if (input.blockId !== undefined) patch.blockId = input.blockId ? oid(input.blockId) : null;
    for (const key of ['unitType', 'floor', 'sizeSqft', 'bedrooms', 'price'] as const)
      if (input[key] !== undefined) patch[key] = input[key];
    if (input.facing !== undefined) patch.facing = input.facing;

    // The status condition makes the SOLD check and the write one atomic step.
    const unit = await UnitModel.findOneAndUpdate(
      { _id: current._id, status: { $ne: 'SOLD' } },
      { $set: patch },
      { returnDocument: 'after', runValidators: true, session: tx.session },
    );
    if (!unit)
      throw new ConflictError('A sold unit cannot be edited', {
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    await recordAudit(
      {
        action: 'unit.updated',
        actorId: actor.id,
        ...target(id),
        metadata: { fields: Object.keys(input) },
      },
      meta,
      tx.session,
    );
    return toUnit(unit);
  });
}

/** Only an AVAILABLE unit can be deleted; the state check and the delete are one atomic update. */
export async function deleteUnit(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'inventory:manage');
  await withTransaction(async (tx) => {
    const gone = await UnitModel.findOneAndUpdate(
      { _id: oid(id), status: 'AVAILABLE' },
      { $set: { deletedAt: new Date(), deletedBy: oid(actor.id) } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!gone) {
      if (!(await UnitModel.exists({ _id: oid(id) }).session(tx.session)))
        throw new NotFoundError('Unit not found');
      throw new ConflictError('Only an available unit can be deleted', {
        code: ERROR_CODES.INVENTORY_IN_USE,
      });
    }
    await recordAudit(
      { action: 'unit.deleted', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
  });
}

/**
 * Hold a unit for `minutes`. ATOMIC: one conditional update succeeds for exactly one caller.
 * A unit is holdable when AVAILABLE, or HELD with an expired hold (so a late worker never blocks
 * a sale). Concurrent holders race on the same document: the loser either gets a write conflict
 * (the transaction retries and then finds the unit taken) or simply matches nothing.
 */
export async function holdUnit(
  actor: Actor,
  id: string,
  input: HoldUnitBody,
  meta: RequestMeta,
): Promise<Unit> {
  requirePermission(actor, 'inventory:hold');
  return withTransaction(async (tx) => {
    const now = new Date();
    const holdUntil = new Date(now.getTime() + input.minutes * 60_000);
    const unit = await UnitModel.findOneAndUpdate(
      {
        _id: oid(id),
        $or: [{ status: 'AVAILABLE' }, { status: 'HELD', holdUntil: { $lte: now } }],
      },
      { $set: { status: 'HELD', holdBy: oid(actor.id), holdUntil } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!unit) {
      if (!(await UnitModel.exists({ _id: oid(id) }).session(tx.session)))
        throw new NotFoundError('Unit not found');
      throw new ConflictError('The unit is not available', {
        code: ERROR_CODES.UNIT_NOT_AVAILABLE,
      });
    }
    await recordAudit(
      {
        action: 'unit.held',
        actorId: actor.id,
        ...target(id),
        metadata: { minutes: input.minutes },
      },
      meta,
      tx.session,
    );
    return toUnit(unit);
  });
}

/** The holder may release their own hold; a manager may release anyone's. */
export async function releaseUnit(actor: Actor, id: string, meta: RequestMeta): Promise<Unit> {
  const manager = hasPermission(actor.roles, 'inventory:manage');
  if (!manager) requirePermission(actor, 'inventory:hold');
  return withTransaction(async (tx) => {
    const unit = await UnitModel.findOneAndUpdate(
      { _id: oid(id), status: 'HELD', ...(manager ? {} : { holdBy: oid(actor.id) }) },
      { $set: { status: 'AVAILABLE', ...CLEAR_HOLD } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!unit) {
      const existing = await UnitModel.findById(id).session(tx.session);
      if (!existing) throw new NotFoundError('Unit not found');
      if (existing.status !== 'HELD')
        throw new ConflictError('The unit is not held', {
          code: ERROR_CODES.INVALID_STATE_TRANSITION,
        });
      throw new ForbiddenError('This hold belongs to someone else');
    }
    await recordAudit(
      { action: 'unit.released', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
    return toUnit(unit);
  });
}

/**
 * Manager-driven transition (AVAILABLE, BOOKED or SOLD; HELD has its own endpoint). The allowed
 * moves come from the shared state machine, and the write only applies if the unit is still in the
 * status that was checked.
 */
export async function changeUnitStatus(
  actor: Actor,
  id: string,
  input: ChangeUnitStatusBody,
  meta: RequestMeta,
): Promise<Unit> {
  requirePermission(actor, 'inventory:manage');
  return withTransaction(async (tx) => {
    const current = await UnitModel.findById(id).session(tx.session);
    if (!current) throw new NotFoundError('Unit not found');
    const from: UnitStatus = current.status;
    if (!canTransition(from, input.status))
      throw new ConflictError(`A ${from} unit cannot become ${input.status}`, {
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
        details: { from, to: input.status },
      });
    const unit = await UnitModel.findOneAndUpdate(
      { _id: current._id, status: from },
      { $set: { status: input.status, ...CLEAR_HOLD } },
      { returnDocument: 'after', session: tx.session },
    );
    if (!unit)
      throw new ConflictError('The unit changed while you were editing it', {
        code: ERROR_CODES.INVALID_STATE_TRANSITION,
      });
    await recordAudit(
      {
        action: 'unit.status_changed',
        actorId: actor.id,
        ...target(id),
        metadata: { from, to: input.status, ...(input.reason ? { reason: input.reason } : {}) },
      },
      meta,
      tx.session,
    );
    return toUnit(unit);
  });
}
