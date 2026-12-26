import { Types } from 'mongoose';
import { ERROR_CODES } from '@re-crm/shared';
import type { CreateProjectBody, Paginated, Project, UpdateProjectBody } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { ConflictError, NotFoundError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { BlockModel } from '../models/block.model';
import { ProjectModel } from '../models/project.model';
import type { ProjectDoc } from '../models/project.model';
import { UnitModel } from '../models/unit.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';
import { toProject } from './inventory.mapper';

export const PROJECT_LIST_CONFIG: ListQueryConfig = {
  sortable: ['createdAt', 'name', 'launchDate', 'status'],
  filterable: {
    status: {
      type: 'enum',
      values: ['UPCOMING', 'ONGOING', 'COMPLETED', 'ON_HOLD'],
    },
    type: { type: 'enum', values: ['RESIDENTIAL', 'COMMERCIAL', 'MIXED_USE', 'LAND'] },
    city: { type: 'string' },
    launchDate: { type: 'date', ops: ['gte', 'lte'] },
  },
  defaultSort: '-createdAt',
};

const oid = (id: string) => new Types.ObjectId(id);
const target = (id: string) => ({ targetType: 'project', targetId: id });

type ProjectRow = ProjectDoc & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };

function toDoc(input: CreateProjectBody | UpdateProjectBody): Partial<ProjectDoc> {
  const doc: Partial<ProjectDoc> = {};
  if (input.name !== undefined) doc.name = input.name;
  if (input.location !== undefined)
    doc.location = {
      city: input.location.city,
      area: input.location.area ?? null,
      address: input.location.address ?? null,
    };
  if (input.type !== undefined) doc.type = input.type;
  if (input.status !== undefined) doc.status = input.status;
  if (input.launchDate !== undefined)
    doc.launchDate = input.launchDate === null ? null : new Date(input.launchDate);
  if (input.priceRange !== undefined) doc.priceRange = input.priceRange;
  if (input.totalUnits !== undefined) doc.totalUnits = input.totalUnits;
  if (input.brochureUrl !== undefined) doc.brochureUrl = input.brochureUrl;
  if (input.description !== undefined) doc.description = input.description;
  return doc;
}

export async function listProjects(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<Project>> {
  requirePermission(actor, 'inventory:read');
  const query = buildListQuery(params, PROJECT_LIST_CONFIG);
  // "city" is a friendly filter name for the nested location.city field.
  if ('city' in query.filter) {
    query.filter['location.city'] = query.filter.city;
    delete query.filter.city;
  }
  const page = await paginate<ProjectDoc>(ProjectModel, query);
  return { ...page, items: (page.items as ProjectRow[]).map(toProject) };
}

export async function getProject(actor: Actor, id: string): Promise<Project> {
  requirePermission(actor, 'inventory:read');
  const project = await ProjectModel.findById(id);
  if (!project) throw new NotFoundError('Project not found');
  return toProject(project);
}

/** Throws 404 unless the project exists (and is not deleted). */
export async function assertProjectExists(id: string): Promise<void> {
  if (!(await ProjectModel.exists({ _id: oid(id) }))) throw new NotFoundError('Project not found');
}

export async function createProject(
  actor: Actor,
  input: CreateProjectBody,
  meta: RequestMeta,
): Promise<Project> {
  requirePermission(actor, 'inventory:manage');
  return withTransaction(async (tx) => {
    const [project] = await ProjectModel.create([{ ...toDoc(input), createdBy: oid(actor.id) }], {
      session: tx.session,
      ordered: true,
    });
    if (!project) throw new Error('project not created');
    await recordAudit(
      {
        action: 'project.created',
        actorId: actor.id,
        ...target(String(project._id)),
        metadata: { type: input.type, status: input.status },
      },
      meta,
      tx.session,
    );
    return toProject(project);
  });
}

export async function updateProject(
  actor: Actor,
  id: string,
  input: UpdateProjectBody,
  meta: RequestMeta,
): Promise<Project> {
  requirePermission(actor, 'inventory:manage');
  return withTransaction(async (tx) => {
    const project = await ProjectModel.findOneAndUpdate(
      { _id: oid(id) },
      { $set: toDoc(input) },
      { returnDocument: 'after', runValidators: true, session: tx.session },
    );
    if (!project) throw new NotFoundError('Project not found');
    await recordAudit(
      {
        action: 'project.updated',
        actorId: actor.id,
        ...target(id),
        metadata: { fields: Object.keys(input) },
      },
      meta,
      tx.session,
    );
    return toProject(project);
  });
}

/**
 * Soft-deletes the project with its blocks and units. Refused while any unit is held, booked or
 * sold: that inventory is committed to a customer and must be resolved first.
 */
export async function deleteProject(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'inventory:manage');
  await withTransaction(async (tx) => {
    const project = await ProjectModel.findOne({ _id: oid(id) }).session(tx.session);
    if (!project) throw new NotFoundError('Project not found');
    const committed = await UnitModel.countDocuments({
      projectId: project._id,
      status: { $ne: 'AVAILABLE' },
    }).session(tx.session);
    if (committed > 0)
      throw new ConflictError('The project has held, booked or sold units', {
        code: ERROR_CODES.INVENTORY_IN_USE,
      });
    const now = new Date();
    const by = oid(actor.id);
    const gone = { $set: { deletedAt: now, deletedBy: by } };
    await UnitModel.updateMany({ projectId: project._id }, gone, { session: tx.session });
    await BlockModel.updateMany({ projectId: project._id }, gone, { session: tx.session });
    await ProjectModel.updateOne({ _id: project._id }, gone, { session: tx.session });
    await recordAudit(
      { action: 'project.deleted', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
  });
}
