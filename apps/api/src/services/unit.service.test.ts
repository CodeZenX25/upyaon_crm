import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, ROLES, UNIT_STATUSES, canTransition } from '@re-crm/shared';
import type { Role, UnitStatus } from '@re-crm/shared';
import { AuditLogModel } from '../models/audit-log.model';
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
} from '../test/inventory-helpers';
import {
  changeUnitStatus,
  createUnit,
  deleteUnit,
  getUnit,
  holdUnit,
  listUnits,
  releaseUnit,
  updateUnit,
} from './unit.service';

beforeAll(async () => {
  await openTestDb();
  await initInventoryModels();
});
afterAll(closeTestDb);
beforeEach(clearInventoryData);

const actorWith = async (role: Role) => actorOf(await makeUser({ roles: [role] }));
const oid = (id: unknown) => new Types.ObjectId(String(id));
const statusOf = async (id: unknown) => (await UnitModel.findById(id))?.status;
const unitBody = {
  unitNo: 'A-101',
  floor: 1,
  sizeSqft: 1200,
  bedrooms: 3,
  price: 8_000_000,
  unitType: 'APARTMENT' as const,
};

describe('permissions (every role x every operation)', () => {
  const matrix: Record<Role, Record<string, boolean>> = {
    ADMIN: {
      read: true,
      create: true,
      update: true,
      remove: true,
      hold: true,
      status: true,
      release: true,
    },
    MARKETING: {
      read: true,
      create: true,
      update: true,
      remove: true,
      hold: false,
      status: true,
      release: true,
    },
    SALES_MANAGER: {
      read: true,
      create: false,
      update: false,
      remove: false,
      hold: true,
      status: false,
      release: true,
    },
    AGENT: {
      read: true,
      create: false,
      update: false,
      remove: false,
      hold: true,
      status: false,
      release: true,
    },
    PARTNER: {
      read: true,
      create: false,
      update: false,
      remove: false,
      hold: false,
      status: false,
      release: false,
    },
    VIEWER: {
      read: true,
      create: false,
      update: false,
      remove: false,
      hold: false,
      status: false,
      release: false,
    },
  };

  it.each(ROLES)('%s gets exactly the expected access', async (role) => {
    const project = await makeProject();
    const actor = await actorWith(role);
    const want = matrix[role];
    const expectCode = (allowed: boolean | undefined) =>
      allowed ? undefined : ERROR_CODES.FORBIDDEN;
    const run = async (name: string, fn: () => Promise<unknown>) => {
      const code = await codeOf(fn);
      // Allowed operations may still fail for business reasons, but never with FORBIDDEN.
      if (want[name]) expect(code, `${role} ${name}`).not.toBe(ERROR_CODES.FORBIDDEN);
      else expect(code, `${role} ${name}`).toBe(expectCode(want[name]));
    };
    const unit = await makeUnit(project._id);
    const held = await makeUnit(project._id, {
      status: 'HELD',
      holdBy: oid(actor.id),
      holdUntil: new Date(Date.now() + 60_000),
    });

    await run('read', () => listUnits(actor, String(project._id), new URLSearchParams()));
    await run('read', () => getUnit(actor, String(unit._id)));
    await run('create', () => createUnit(actor, String(project._id), unitBody, meta));
    await run('update', () => updateUnit(actor, String(unit._id), { price: 1 }, meta));
    await run('hold', () => holdUnit(actor, String(unit._id), { minutes: 30 }, meta));
    await run('status', () =>
      changeUnitStatus(actor, String(unit._id), { status: 'BOOKED' }, meta),
    );
    await run('release', () => releaseUnit(actor, String(held._id), meta));
    await run('remove', () => deleteUnit(actor, String(unit._id), meta));
  });
});

describe('state machine (table driven)', () => {
  const targets = ['AVAILABLE', 'BOOKED', 'SOLD'] as const;
  const cases = UNIT_STATUSES.flatMap((from) => targets.map((to) => ({ from, to })));

  it.each(cases)('$from -> $to', async ({ from, to }) => {
    const manager = await actorWith('MARKETING');
    const project = await makeProject();
    const holder = await makeUser({ roles: ['AGENT'] });
    const unit = await makeUnit(project._id, {
      status: from,
      holdBy: from === 'HELD' ? holder._id : null,
      holdUntil: from === 'HELD' ? new Date(Date.now() + 3_600_000) : null,
    });

    const code = await codeOf(() =>
      changeUnitStatus(manager, String(unit._id), { status: to, reason: 'test' }, meta),
    );

    if (canTransition(from, to)) {
      expect(code).toBe('OK');
      const after = await UnitModel.findById(unit._id);
      expect(after?.status).toBe(to);
      expect(after?.holdBy).toBeNull(); // any move out of HELD drops the hold
      expect(after?.holdUntil).toBeNull();
      const entries = await AuditLogModel.find({ action: 'unit.status_changed' });
      expect(entries).toHaveLength(1);
      expect(entries[0]?.metadata).toMatchObject({ from, to, reason: 'test' });
    } else {
      expect(code).toBe(ERROR_CODES.INVALID_STATE_TRANSITION);
      expect(await statusOf(unit._id)).toBe(from);
      expect(await auditActions({ action: 'unit.status_changed' })).toEqual([]);
    }
  });

  it('an unknown unit is 404', async () => {
    const manager = await actorWith('ADMIN');
    expect(
      await codeOf(() =>
        changeUnitStatus(manager, String(new Types.ObjectId()), { status: 'BOOKED' }, meta),
      ),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('SOLD is terminal: nothing moves it', async () => {
    const manager = await actorWith('ADMIN');
    const project = await makeProject();
    const unit = await makeUnit(project._id, { status: 'SOLD' });
    for (const to of targets)
      expect(
        await codeOf(() => changeUnitStatus(manager, String(unit._id), { status: to }, meta)),
      ).toBe(ERROR_CODES.INVALID_STATE_TRANSITION);
  });

  it('a full lifecycle works and leaves one audit entry per step', async () => {
    const agent = await actorWith('AGENT');
    const manager = await actorWith('ADMIN');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const id = String(unit._id);
    await holdUnit(agent, id, { minutes: 15 }, meta);
    await changeUnitStatus(manager, id, { status: 'BOOKED' }, meta);
    await changeUnitStatus(manager, id, { status: 'SOLD' }, meta);
    expect(await statusOf(id)).toBe('SOLD');
    expect(await auditActions({ targetId: id })).toEqual([
      'unit.held',
      'unit.status_changed',
      'unit.status_changed',
    ]);
  });
});

describe('holds', () => {
  it('holds an available unit for the requested time and audits it', async () => {
    const agent = await actorWith('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const before = Date.now();
    const result = await holdUnit(agent, String(unit._id), { minutes: 30 }, meta);
    expect(result).toMatchObject({ status: 'HELD', holdBy: agent.id });
    const until = new Date(result.holdUntil as string).getTime();
    expect(until).toBeGreaterThanOrEqual(before + 30 * 60_000 - 1000);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60_000 + 1000);
    expect(await auditActions({ targetId: String(unit._id) })).toEqual(['unit.held']);
  });

  it.each(['BOOKED', 'SOLD'] as const)('a %s unit cannot be held', async (status) => {
    const agent = await actorWith('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id, { status });
    expect(await codeOf(() => holdUnit(agent, String(unit._id), { minutes: 5 }, meta))).toBe(
      ERROR_CODES.UNIT_NOT_AVAILABLE,
    );
    expect(await auditActions({ action: 'unit.held' })).toEqual([]);
  });

  it('a unit held by someone else (not expired) cannot be held', async () => {
    const a = await actorWith('AGENT');
    const b = await actorWith('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    await holdUnit(a, String(unit._id), { minutes: 30 }, meta);
    expect(await codeOf(() => holdUnit(b, String(unit._id), { minutes: 30 }, meta))).toBe(
      ERROR_CODES.UNIT_NOT_AVAILABLE,
    );
    expect((await UnitModel.findById(unit._id))?.holdBy?.toString()).toBe(a.id);
  });

  it('an EXPIRED hold can be taken over (the worker being late never blocks a sale)', async () => {
    const a = await actorWith('AGENT');
    const b = await actorWith('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id, {
      status: 'HELD',
      holdBy: oid(a.id),
      holdUntil: new Date(Date.now() - 1000),
    });
    const result = await holdUnit(b, String(unit._id), { minutes: 10 }, meta);
    expect(result).toMatchObject({ status: 'HELD', holdBy: b.id });
  });

  it('an unknown unit is 404', async () => {
    const agent = await actorWith('AGENT');
    expect(
      await codeOf(() => holdUnit(agent, String(new Types.ObjectId()), { minutes: 5 }, meta)),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('a soft-deleted unit cannot be held', async () => {
    const admin = await actorWith('ADMIN');
    const agent = await actorWith('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    await deleteUnit(admin, String(unit._id), meta);
    expect(await codeOf(() => holdUnit(agent, String(unit._id), { minutes: 5 }, meta))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
  });
});

describe('holds under concurrency: exactly one winner', () => {
  it('10 agents hold the same unit at the same instant: one succeeds, nine are refused', async () => {
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const agents = await Promise.all(Array.from({ length: 10 }, () => actorWith('AGENT')));

    const outcomes = await Promise.all(
      agents.map((a) => codeOf(() => holdUnit(a, String(unit._id), { minutes: 30 }, meta))),
    );

    expect(outcomes.filter((c) => c === 'OK')).toHaveLength(1);
    expect(outcomes.filter((c) => c === ERROR_CODES.UNIT_NOT_AVAILABLE)).toHaveLength(9);
    const winner = agents[outcomes.indexOf('OK')];
    const after = await UnitModel.findById(unit._id);
    expect(after?.status).toBe('HELD');
    expect(after?.holdBy?.toString()).toBe(winner?.id);
    // One audit entry only: the losers' transactions left nothing behind.
    expect(await auditActions({ action: 'unit.held' })).toHaveLength(1);
  });

  it('the same user double-clicking: one success, the second is refused', async () => {
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const agent = await actorWith('AGENT');
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => codeOf(() => holdUnit(agent, String(unit._id), { minutes: 5 }, meta))),
    );
    expect(outcomes.filter((c) => c === 'OK')).toHaveLength(1);
  });

  it('many units x many agents: every unit ends with exactly one holder', async () => {
    const project = await makeProject();
    const units = await Promise.all(Array.from({ length: 8 }, () => makeUnit(project._id)));
    const agents = await Promise.all(Array.from({ length: 5 }, () => actorWith('AGENT')));

    const results = await Promise.all(
      units.flatMap((u) =>
        agents.map(async (a) => ({
          unit: String(u._id),
          agent: a.id,
          code: await codeOf(() => holdUnit(a, String(u._id), { minutes: 30 }, meta)),
        })),
      ),
    );

    for (const u of units) {
      const forUnit = results.filter((r) => r.unit === String(u._id));
      const winners = forUnit.filter((r) => r.code === 'OK');
      expect(winners).toHaveLength(1);
      expect((await UnitModel.findById(u._id))?.holdBy?.toString()).toBe(winners[0]?.agent);
    }
    expect(await auditActions({ action: 'unit.held' })).toHaveLength(units.length);
  });

  it('two takeovers of the same EXPIRED hold: one wins', async () => {
    const project = await makeProject();
    const old = await actorWith('AGENT');
    const unit = await makeUnit(project._id, {
      status: 'HELD',
      holdBy: oid(old.id),
      holdUntil: new Date(Date.now() - 5000),
    });
    const [a, b] = await Promise.all([actorWith('AGENT'), actorWith('AGENT')]);
    const outcomes = await Promise.all(
      [a, b].map((x) => codeOf(() => holdUnit(x, String(unit._id), { minutes: 30 }, meta))),
    );
    expect(outcomes.filter((c) => c === 'OK')).toHaveLength(1);
  });

  it('a hold racing a manager booking: exactly one of them wins and the end state is consistent', async () => {
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const agent = await actorWith('AGENT');
    const manager = await actorWith('ADMIN');
    const [hold, book] = await Promise.all([
      codeOf(() => holdUnit(agent, String(unit._id), { minutes: 30 }, meta)),
      codeOf(() => changeUnitStatus(manager, String(unit._id), { status: 'BOOKED' }, meta)),
    ]);
    const after = await UnitModel.findById(unit._id);
    if (hold === 'OK' && book === 'OK') {
      // Hold first, then HELD -> BOOKED is a legal move: the hold must have been cleared.
      expect(after?.status).toBe('BOOKED');
      expect(after?.holdBy).toBeNull();
    } else {
      expect([hold, book].filter((c) => c === 'OK')).toHaveLength(1);
      expect(after?.status).toBe(hold === 'OK' ? 'HELD' : 'BOOKED');
    }
  });
});

describe('release', () => {
  const heldBy = async (userId: string) => {
    const project = await makeProject();
    return makeUnit(project._id, {
      status: 'HELD',
      holdBy: oid(userId),
      holdUntil: new Date(Date.now() + 600_000),
    });
  };

  it('the holder releases their own hold', async () => {
    const agent = await actorWith('AGENT');
    const unit = await heldBy(agent.id);
    const result = await releaseUnit(agent, String(unit._id), meta);
    expect(result).toMatchObject({ status: 'AVAILABLE', holdBy: null, holdUntil: null });
    expect(await auditActions({ targetId: String(unit._id) })).toEqual(['unit.released']);
  });

  it("an agent cannot release someone else's hold, a manager can", async () => {
    const owner = await actorWith('AGENT');
    const other = await actorWith('AGENT');
    const manager = await actorWith('ADMIN');
    const unit = await heldBy(owner.id);
    expect(await codeOf(() => releaseUnit(other, String(unit._id), meta))).toBe(
      ERROR_CODES.FORBIDDEN,
    );
    expect(await statusOf(unit._id)).toBe('HELD');
    expect(await codeOf(() => releaseUnit(manager, String(unit._id), meta))).toBe('OK');
    expect(await statusOf(unit._id)).toBe('AVAILABLE');
  });

  it('releasing a unit that is not held is a conflict; unknown is 404', async () => {
    const agent = await actorWith('AGENT');
    const project = await makeProject();
    const free = await makeUnit(project._id);
    expect(await codeOf(() => releaseUnit(agent, String(free._id), meta))).toBe(
      ERROR_CODES.INVALID_STATE_TRANSITION,
    );
    expect(await codeOf(() => releaseUnit(agent, String(new Types.ObjectId()), meta))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
  });

  it('release and re-hold in a race leave a single consistent holder', async () => {
    const a = await actorWith('AGENT');
    const b = await actorWith('AGENT');
    const unit = await heldBy(a.id);
    await Promise.all([
      codeOf(() => releaseUnit(a, String(unit._id), meta)),
      codeOf(() => holdUnit(b, String(unit._id), { minutes: 10 }, meta)),
    ]);
    const after = await UnitModel.findById(unit._id);
    // Either b's hold landed after the release (HELD by b) or it was refused (AVAILABLE).
    if (after?.status === 'HELD') expect(after.holdBy?.toString()).toBe(b.id);
    else {
      expect(after?.status).toBe('AVAILABLE');
      expect(after?.holdBy).toBeNull();
    }
  });
});

describe('create, update, delete', () => {
  it('creates a unit in a project (and audits it); unit number is unique per project, case-insensitively', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const block = await makeBlock(project._id);
    const unit = await createUnit(
      admin,
      String(project._id),
      { ...unitBody, blockId: String(block._id) },
      meta,
    );
    expect(unit).toMatchObject({
      unitNo: 'A-101',
      status: 'AVAILABLE',
      blockId: String(block._id),
    });
    expect(await auditActions({ action: 'unit.created' })).toHaveLength(1);

    for (const dup of ['A-101', 'a-101'])
      expect(
        await codeOf(() =>
          createUnit(admin, String(project._id), { ...unitBody, unitNo: dup }, meta),
        ),
      ).toBe(ERROR_CODES.DUPLICATE_KEY);

    // The same number in another project is fine.
    const other = await makeProject();
    expect(await codeOf(() => createUnit(admin, String(other._id), unitBody, meta))).toBe('OK');
  });

  it('rejects an unknown project and a block from another project', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const other = await makeProject();
    const foreignBlock = await makeBlock(other._id);
    expect(
      await codeOf(() => createUnit(admin, String(new Types.ObjectId()), unitBody, meta)),
    ).toBe(ERROR_CODES.NOT_FOUND);
    expect(
      await codeOf(() =>
        createUnit(
          admin,
          String(project._id),
          { ...unitBody, blockId: String(foreignBlock._id) },
          meta,
        ),
      ),
    ).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it('updates fields but never the status; a SOLD unit is frozen', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    const unit = await makeUnit(project._id, { status: 'BOOKED' });
    const updated = await updateUnit(admin, String(unit._id), { price: 9_999_999, floor: 4 }, meta);
    expect(updated).toMatchObject({ price: 9_999_999, floor: 4, status: 'BOOKED' });

    const sold = await makeUnit(project._id, { status: 'SOLD' });
    expect(await codeOf(() => updateUnit(admin, String(sold._id), { price: 1 }, meta))).toBe(
      ERROR_CODES.INVALID_STATE_TRANSITION,
    );
    expect(
      await codeOf(() => updateUnit(admin, String(new Types.ObjectId()), { price: 1 }, meta)),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('renaming onto an existing number is refused', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    await makeUnit(project._id, { unitNo: 'B-1' });
    const unit = await makeUnit(project._id, { unitNo: 'B-2' });
    expect(await codeOf(() => updateUnit(admin, String(unit._id), { unitNo: 'b-1' }, meta))).toBe(
      ERROR_CODES.DUPLICATE_KEY,
    );
  });

  it('only an AVAILABLE unit can be deleted; deleting frees the unit number', async () => {
    const admin = await actorWith('ADMIN');
    const project = await makeProject();
    for (const status of ['HELD', 'BOOKED', 'SOLD'] as UnitStatus[]) {
      const u = await makeUnit(project._id, { status });
      expect(await codeOf(() => deleteUnit(admin, String(u._id), meta))).toBe(
        ERROR_CODES.INVENTORY_IN_USE,
      );
    }
    const free = await makeUnit(project._id, { unitNo: 'Z-9' });
    await deleteUnit(admin, String(free._id), meta);
    expect(await codeOf(() => getUnit(admin, String(free._id)))).toBe(ERROR_CODES.NOT_FOUND);
    expect(
      await codeOf(() =>
        createUnit(admin, String(project._id), { ...unitBody, unitNo: 'Z-9' }, meta),
      ),
    ).toBe('OK');
    expect(await codeOf(() => deleteUnit(admin, String(new Types.ObjectId()), meta))).toBe(
      ERROR_CODES.NOT_FOUND,
    );
  });
});

describe('listing', () => {
  it('filters by status, block, type and ranges; sorts; and paginates', async () => {
    const viewer = await actorWith('VIEWER');
    const project = await makeProject();
    const block = await makeBlock(project._id);
    await makeUnit(project._id, { unitNo: 'A1', floor: 1, price: 100, blockId: block._id });
    await makeUnit(project._id, { unitNo: 'A2', floor: 2, price: 200, status: 'SOLD' });
    await makeUnit(project._id, { unitNo: 'A3', floor: 3, price: 300, unitType: 'SHOP' });
    await makeUnit(project._id, {
      unitNo: 'A4',
      floor: 3,
      price: 400,
      status: 'HELD',
      holdBy: oid(viewer.id),
      holdUntil: new Date(Date.now() + 1000),
    });
    const list = async (qs: string) =>
      listUnits(viewer, String(project._id), new URLSearchParams(qs));
    const nos = async (qs: string) => (await list(qs)).items.map((u) => u.unitNo);

    expect(await nos('')).toEqual(['A1', 'A2', 'A3', 'A4']); // default: floor, unitNo
    expect(await nos('filter[status]=SOLD')).toEqual(['A2']);
    expect(await nos('filter[status]=SOLD,HELD&sort=-price')).toEqual(['A4', 'A2']);
    expect(await nos(`filter[blockId]=${String(block._id)}`)).toEqual(['A1']);
    expect(await nos('filter[unitType]=SHOP')).toEqual(['A3']);
    expect(await nos('filter[price][gte]=200&filter[price][lte]=300')).toEqual(['A2', 'A3']);
    expect(await nos('filter[floor]=3&sort=-unitNo')).toEqual(['A4', 'A3']);
    const page = await list('pageSize=2&page=2');
    expect(page).toMatchObject({ total: 4, totalPages: 2, page: 2 });
    expect(page.items.map((u) => u.unitNo)).toEqual(['A3', 'A4']);
  });

  it('rejects non-whitelisted filter and sort fields and operator injection', async () => {
    const viewer = await actorWith('VIEWER');
    const project = await makeProject();
    const bad = (qs: string) =>
      codeOf(() => listUnits(viewer, String(project._id), new URLSearchParams(qs)));
    expect(await bad('filter[holdBy]=x')).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await bad('sort=unitNoKey')).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await bad('filter[status]=NOPE')).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await bad('filter[price][$gt]=1')).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
    expect(await bad('pageSize=500')).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it('exposes the hold only while a unit is HELD, and never internal fields', async () => {
    const viewer = await actorWith('VIEWER');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const dto = await getUnit(viewer, String(unit._id));
    expect(dto).toMatchObject({ status: 'AVAILABLE', holdBy: null, holdUntil: null });
    expect(Object.keys(dto)).not.toContain('unitNoKey');
    expect(Object.keys(dto)).not.toContain('deletedAt');
  });

  it('listing an unknown project is 404', async () => {
    const viewer = await actorWith('VIEWER');
    expect(
      await codeOf(() => listUnits(viewer, String(new Types.ObjectId()), new URLSearchParams())),
    ).toBe(ERROR_CODES.NOT_FOUND);
  });
});
