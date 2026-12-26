import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { actorOf, makeUser } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import {
  clearInventoryData,
  codeOf,
  initInventoryModels,
  makeProject,
  makeUnit,
} from '../test/inventory-helpers';
import { getInventoryStats } from './inventory-stats.service';

beforeAll(async () => {
  await openTestDb();
  await initInventoryModels();
});
afterAll(closeTestDb);
beforeEach(clearInventoryData);

const viewer = async () => actorOf(await makeUser({ roles: ['VIEWER'] }));

describe('inventory stats', () => {
  it('counts by status per project and unit type, with the sold-out percentage', async () => {
    const actor = await viewer();
    const a = await makeProject({ name: 'Alpha' });
    const b = await makeProject({ name: 'Beta' });
    await makeUnit(a._id, { status: 'AVAILABLE' });
    await makeUnit(a._id, { status: 'AVAILABLE' });
    await makeUnit(a._id, { status: 'HELD' });
    await makeUnit(a._id, { status: 'SOLD' });
    await makeUnit(a._id, { status: 'SOLD', unitType: 'SHOP' });
    await makeUnit(a._id, { status: 'BOOKED', unitType: 'SHOP' });
    await makeUnit(b._id, { status: 'SOLD', unitType: 'PENTHOUSE' });

    const stats = await getInventoryStats(actor);

    expect(stats.projects.map((p) => p.name)).toEqual(['Alpha', 'Beta']);
    const alpha = stats.projects[0];
    expect(alpha).toMatchObject({
      total: 6,
      counts: { AVAILABLE: 2, HELD: 1, BOOKED: 1, SOLD: 2 },
      soldOutPercent: 33.3,
    });
    expect(alpha?.byType).toEqual([
      {
        unitType: 'APARTMENT',
        total: 4,
        counts: { AVAILABLE: 2, HELD: 1, BOOKED: 0, SOLD: 1 },
        soldOutPercent: 25,
      },
      {
        unitType: 'SHOP',
        total: 2,
        counts: { AVAILABLE: 0, HELD: 0, BOOKED: 1, SOLD: 1 },
        soldOutPercent: 50,
      },
    ]);
    expect(stats.projects[1]).toMatchObject({ total: 1, soldOutPercent: 100 });
    expect(stats.totals).toEqual({
      total: 7,
      counts: { AVAILABLE: 2, HELD: 1, BOOKED: 1, SOLD: 3 },
      soldOutPercent: 42.9,
    });
  });

  it('includes projects with no units (zeros) and ignores deleted units', async () => {
    const actor = await viewer();
    const empty = await makeProject({ name: 'Empty' });
    const p = await makeProject({ name: 'Has units' });
    const u = await makeUnit(p._id);
    await u.softDelete();
    const stats = await getInventoryStats(actor);
    expect(stats.projects.find((x) => x.projectId === String(empty._id))).toMatchObject({
      total: 0,
      soldOutPercent: 0,
      byType: [],
    });
    expect(stats.totals.total).toBe(0);
  });

  it('can be limited to one project; unknown project is 404; empty database is all zeros', async () => {
    const actor = await viewer();
    expect(await getInventoryStats(actor)).toMatchObject({ projects: [], totals: { total: 0 } });
    const a = await makeProject();
    const b = await makeProject();
    await makeUnit(a._id);
    await makeUnit(b._id);
    await makeUnit(b._id);
    const only = await getInventoryStats(actor, String(b._id));
    expect(only.projects).toHaveLength(1);
    expect(only.totals.total).toBe(2);
    expect(await codeOf(() => getInventoryStats(actor, String(new Types.ObjectId())))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
  });

  it('needs inventory:read', async () => {
    const nobody = actorOf({ _id: new Types.ObjectId(), roles: [], teamId: null });
    expect(await codeOf(() => getInventoryStats(nobody))).toBe(ERROR_CODES.FORBIDDEN);
  });
});
