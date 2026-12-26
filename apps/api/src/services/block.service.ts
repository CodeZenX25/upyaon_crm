import { Types } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type { Block, CreateBlockBody, UpdateBlockBody } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, NotFoundError } from '../lib/errors';
import { BlockModel } from '../models/block.model';
import { UnitModel } from '../models/unit.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { toBlock } from './inventory.mapper';
import { assertProjectExists } from './project.service';

const oid = (id: string) => new Types.ObjectId(id);
const target = (id: string) => ({ targetType: 'block', targetId: id });

export async function listBlocks(actor: Actor, projectId: string): Promise<Block[]> {
  requirePermission(actor, 'inventory:read');
  await assertProjectExists(projectId);
  const blocks = await BlockModel.find({ projectId: oid(projectId) }).sort({ name: 1 });
  return blocks.map(toBlock);
}

export async function createBlock(
  actor: Actor,
  projectId: string,
  input: CreateBlockBody,
  meta: RequestMeta,
): Promise<Block> {
  requirePermission(actor, 'inventory:manage');
  await assertProjectExists(projectId);
  return withTransaction(async (tx) => {
    const [block] = await BlockModel.create(
      [{ projectId: oid(projectId), name: input.name, floors: input.floors ?? null }],
      { session: tx.session, ordered: true },
    );
    if (!block) throw new Error('block not created');
    await recordAudit(
      {
        action: 'block.created',
        actorId: actor.id,
        ...target(String(block._id)),
        metadata: { projectId },
      },
      meta,
      tx.session,
    );
    return toBlock(block);
  });
}

export async function updateBlock(
  actor: Actor,
  id: string,
  input: UpdateBlockBody,
  meta: RequestMeta,
): Promise<Block> {
  requirePermission(actor, 'inventory:manage');
  return withTransaction(async (tx) => {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.floors !== undefined) patch.floors = input.floors;
    const block = await BlockModel.findOneAndUpdate(
      { _id: oid(id) },
      { $set: patch },
      { returnDocument: 'after', runValidators: true, session: tx.session },
    );
    if (!block) throw new NotFoundError('Block not found');
    await recordAudit(
      {
        action: 'block.updated',
        actorId: actor.id,
        ...target(id),
        metadata: { fields: Object.keys(input) },
      },
      meta,
      tx.session,
    );
    return toBlock(block);
  });
}

export async function deleteBlock(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'inventory:manage');
  await withTransaction(async (tx) => {
    const block = await BlockModel.findOne({ _id: oid(id) }).session(tx.session);
    if (!block) throw new NotFoundError('Block not found');
    if (await UnitModel.exists({ blockId: block._id }).session(tx.session))
      throw new ConflictError('The block still has units', { code: ERROR_CODES.INVENTORY_IN_USE });
    await BlockModel.updateOne(
      { _id: block._id },
      { $set: { deletedAt: new Date(), deletedBy: oid(actor.id) } },
      { session: tx.session },
    );
    await recordAudit(
      { action: 'block.deleted', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
  });
}
