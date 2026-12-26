import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, ROLES } from '@re-crm/shared';
import type { CreateProjectBody, Role } from '@re-crm/shared';
import { BlockModel } from '../models/block.model';
import { ProjectModel } from '../models/project.model';
import { UnitModel } from '../models/unit.model';
import { actorOf, auditActions, makeUser, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import {
  clearInventoryData,
  codeOf,
  initInventoryModels,
  makeBlock,
  makeProject,
  makeUnit,
  projectBody,
} from '../test/inventory-helpers';
import { createBlock, deleteBlock, listBlocks, updateBlock } from './block.service';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  updateProject,
} from './project.service';

beforeAll(async () => {
  await openTestDb();
  await initInventoryModels();
});
afterAll(closeTestDb);
beforeEach(clearInventoryData);

const actorWith = async (role: Role) => actorOf(await makeUser({ roles: [role] }));

describe('project permissions (every role)', () => {
  const canManage = new Set<Role>(['ADMIN', 'MARKETING']);
  it.each(ROLES)('%s', async (role) => {
    const actor = await actorWith(role);
    const project = await makeProject();
    const id = String(project._id);

    // Everyone can read.
    expect(await codeOf(() => listProjects(actor, new URLSearchParams()))).toBe('OK');
    expect(await codeOf(() => getProject(actor, id))).toBe('OK');

    // Only ADMIN and MARKETING manage.
    const writes = [
      () => createProject(actor, projectBody(), meta),
      () => updateProject(actor, id, { status: 'COMPLETED' }, meta),
      () => createBlock(actor, id, { name: `B-${role}` }, meta),
      () => deleteProject(actor, id, meta),
    ];
    for (const write of writes) {
      const code = await codeOf(write);
      if (canManage.has(role)) expect(code).toBe('OK');
      else expect(code).toBe(ERROR_CODES.FORBIDDEN);
    }
  });
});

describe('project CRUD', () => {
  const full: CreateProjectBody = {
    name: 'Sky Heights',
    location: { city: 'Dhaka', area: 'Gulshan', address: 'Road 12' },
    type: 'RESIDENTIAL',
    status: 'UPCOMING',
    launchDate: '2026-09-01',
    priceRange: { min: 5_000_000, max: 12_000_000 },
    totalUnits: 120,
    brochureUrl: 'https://cdn.example.com/sky.pdf',
    description: 'Twelve floors.',
  };

  it('creates a project with every field and audits it', async () => {
    const admin = await actorWith('ADMIN');
    const project = await createProject(admin, full, meta);
    expect(project).toMatchObject({
      name: 'Sky Heights',
      location: { city: 'Dhaka', area: 'Gulshan', address: 'Road 12' },
      type: 'RESIDENTIAL',
      status: 'UPCOMING',
      priceRange: { min: 5_000_000, max: 12_000_000 },
      totalUnits: 120,
      brochureUrl: 'https://cdn.example.com/sky.pdf',
    });
    expect(project.launchDate).toBe('2026-09-01T00:00:00.000Z');
    expect(await auditActions({ targetId: project.id })).toEqual(['project.created']);
  });

  it('project names are unique among live projects; a deleted name can be reused', async () => {
    const admin = await actorWith('ADMIN');
    const first = await createProject(admin, { ...full }, meta);
    expect(await codeOf(() => createProject(admin, { ...full }, meta))).toBe(
      ERROR_CODES.DUPLICATE_KEY,
    );
    await deleteProject(admin, first.id, meta);
    expect(await codeOf(() => createProject(admin, { ...full }, meta))).toBe('OK');
  });

  it('updates some fields, can clear optional ones, and rejects an unknown id', async () => {
    const admin = await actorWith('MARKETING');
    const project = await createProject(admin, full, meta);
    const updated = await updateProject(
      admin,
      project.id,
      { status: 'ONGOING', brochureUrl: null, priceRange: null, totalUnits: null },
      meta,
    );
    expect(updated).toMatchObject({
      status: 'ONGOING',
      brochureUrl: null,
      priceRange: null,
      totalUnits: null,
      name: 'Sky Heights',
    });
    expect(await auditActions({ action: 'project.updated' })).toHaveLength(1);
    expect(
      await codeOf(() =>
        updateProject(admin, String(new Types.ObjectId()), { status: 'ONGOING' }, meta),
      ),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('get returns 404 for unknown and deleted projects', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    await deleteProject(admin, String(project._id), meta);
    expect(await codeOf(() => getProject(admin, String(project._id)))).toBe(ERROR_CODES.NOT_FOUND);
    expect(await codeOf(() => getProject(admin, String(new Types.ObjectId())))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
  });

  it('deleting removes the project, its blocks and its units from view', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const block = await makeBlock(project._id);
    await makeUnit(project._id, { blockId: block._id });
    await makeUnit(project._id);
    await deleteProject(admin, String(project._id), meta);
    expect(await UnitModel.countDocuments({ projectId: project._id })).toBe(0);
    expect(await BlockModel.countDocuments({ projectId: project._id })).toBe(0);
    expect(await ProjectModel.countDocuments({ _id: project._id })).toBe(0);
    // ...but the rows are kept (soft delete)
    expect(await UnitModel.find({ projectId: project._id }).withDeleted()).toHaveLength(2);
    expect(await auditActions({ action: 'project.deleted' })).toHaveLength(1);
  });

  it.each(['HELD', 'BOOKED', 'SOLD'] as const)(
    'deleting is refused while a unit is %s, and nothing is deleted',
    async (status) => {
      const admin = await actorWith('ADMIN');
      const project = await makeProject();
      await makeUnit(project._id);
      await makeUnit(project._id, { status });
      expect(await codeOf(() => deleteProject(admin, String(project._id), meta))).toBe(
        ERROR_CODES.INVENTORY_IN_USE,
      );
      expect(await UnitModel.countDocuments({ projectId: project._id })).toBe(2);
      expect(await ProjectModel.countDocuments({ _id: project._id })).toBe(1);
      expect(await auditActions({ action: 'project.deleted' })).toEqual([]);
    },
  );
});

describe('project list', () => {
  it('filters by status, type and city; sorts; paginates', async () => {
    const viewer = await actorWith('VIEWER');
    await makeProject({
      name: 'Alpha',
      status: 'ONGOING',
      type: 'RESIDENTIAL',
      location: { city: 'Dhaka' },
    });
    await makeProject({
      name: 'Bravo',
      status: 'COMPLETED',
      type: 'COMMERCIAL',
      location: { city: 'Chattogram' },
    });
    await makeProject({
      name: 'Charlie',
      status: 'ONGOING',
      type: 'COMMERCIAL',
      location: { city: 'Dhaka' },
    });
    const names = async (qs: string) =>
      (await listProjects(viewer, new URLSearchParams(qs))).items.map((p) => p.name);

    expect(await names('sort=name')).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(await names('filter[status]=ONGOING&sort=name')).toEqual(['Alpha', 'Charlie']);
    expect(await names('filter[type]=COMMERCIAL&sort=-name')).toEqual(['Charlie', 'Bravo']);
    expect(await names('filter[city]=Chattogram')).toEqual(['Bravo']);
    expect(
      await names('filter[status]=ONGOING&filter[city]=Dhaka&filter[type]=COMMERCIAL'),
    ).toEqual(['Charlie']);
    const page = await listProjects(viewer, new URLSearchParams('sort=name&pageSize=2&page=2'));
    expect(page).toMatchObject({ total: 3, totalPages: 2 });
    expect(page.items.map((p) => p.name)).toEqual(['Charlie']);
  });

  it('rejects unknown filters and sorts', async () => {
    const viewer = await actorWith('VIEWER');
    expect(
      await codeOf(() => listProjects(viewer, new URLSearchParams('filter[createdBy]=x'))),
    ).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await codeOf(() => listProjects(viewer, new URLSearchParams('sort=description')))).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
  });
});

describe('blocks', () => {
  it('creates, lists (sorted), renames and deletes a block, with audit entries', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const pid = String(project._id);
    const b = await createBlock(admin, pid, { name: 'Block B', floors: 10 }, meta);
    await createBlock(admin, pid, { name: 'Block A' }, meta);
    expect((await listBlocks(admin, pid)).map((x) => x.name)).toEqual(['Block A', 'Block B']);

    const renamed = await updateBlock(admin, b.id, { name: 'Tower B', floors: null }, meta);
    expect(renamed).toMatchObject({ name: 'Tower B', floors: null });

    await deleteBlock(admin, b.id, meta);
    expect((await listBlocks(admin, pid)).map((x) => x.name)).toEqual(['Block A']);
    expect(await auditActions({ targetType: 'block' })).toEqual([
      'block.created',
      'block.created',
      'block.updated',
      'block.deleted',
    ]);
  });

  it('block names are unique within a project but reusable across projects', async () => {
    const admin = await actorWith('ADMIN');
    const p1 = await makeProject();
    const p2 = await makeProject();
    await createBlock(admin, String(p1._id), { name: 'Block A' }, meta);
    expect(await codeOf(() => createBlock(admin, String(p1._id), { name: 'Block A' }, meta))).toBe(
      ERROR_CODES.DUPLICATE_KEY,
    );
    expect(await codeOf(() => createBlock(admin, String(p2._id), { name: 'Block A' }, meta))).toBe(
      'OK',
    );
  });

  it('a block with units cannot be deleted', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const block = await makeBlock(project._id);
    await makeUnit(project._id, { blockId: block._id });
    expect(await codeOf(() => deleteBlock(admin, String(block._id), meta))).toBe(
      ERROR_CODES.INVENTORY_IN_USE,
    );
  });

  it('unknown project / block ids are 404', async () => {
    const admin = await actorWith('ADMIN');
    const missing = String(new Types.ObjectId());
    expect(await codeOf(() => listBlocks(admin, missing))).toBe(ERROR_CODES.NOT_FOUND);
    expect(await codeOf(() => createBlock(admin, missing, { name: 'X' }, meta))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
    expect(await codeOf(() => updateBlock(admin, missing, { name: 'X' }, meta))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
    expect(await codeOf(() => deleteBlock(admin, missing, meta))).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('only manage roles may write; everyone with read may list', async () => {
    const project = await makeProject();
    const pid = String(project._id);
    const agent = await actorWith('AGENT');
    expect(await codeOf(() => listBlocks(agent, pid))).toBe('OK');
    expect(await codeOf(() => createBlock(agent, pid, { name: 'X' }, meta))).toBe(
      ERROR_CODES.FORBIDDEN,
    );
  });
});
