import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LeadModel } from '../models/lead.model';
import { auditActions, makeUser, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { assignLead, autoAssignLead, bulkAssign } from './lead-assign.service';

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);

const teamA = new Types.ObjectId();
const teamB = new Types.ObjectId();
let admin: TestActor;
let managerA: TestActor;
let agentA: TestActor;
let agentB: TestActor;
beforeEach(async () => {
  await clearLeadData();
  admin = await makeActor(['ADMIN']);
  managerA = await makeActor(['SALES_MANAGER'], teamA);
  agentA = await makeActor(['AGENT'], teamA);
  agentB = await makeActor(['AGENT'], teamB);
});

describe('assignLead', () => {
  it('sets owner, team and time, and audits who it went to', async () => {
    const lead = await insertLead();
    const res = await assignLead(admin.actor, String(lead._id), agentA.id, meta);
    expect(res).toMatchObject({ ownerId: agentA.id, teamId: String(teamA) });
    expect(res.assignedAt).not.toBeNull();
    expect(await auditActions({ targetId: String(lead._id) })).toEqual(['lead.assigned']);
  });

  it('reassigning replaces the owner and the team', async () => {
    const lead = await insertLead({ ownerId: agentA.oid, teamId: teamA });
    const res = await assignLead(admin.actor, String(lead._id), agentB.id, meta);
    expect(res).toMatchObject({ ownerId: agentB.id, teamId: String(teamB) });
  });

  it('needs lead:assign: agents, viewers and marketing cannot', async () => {
    const lead = await insertLead({ ownerId: agentA.oid, teamId: teamA });
    for (const who of [agentA, await makeActor(['VIEWER']), await makeActor(['MARKETING'])]) {
      expect(await codeOf(() => assignLead(who.actor, String(lead._id), agentA.id, meta))).toBe(
        'FORBIDDEN',
      );
    }
  });

  it('a team manager assigns inside their team only, and only leads they can see', async () => {
    const mine = await insertLead({ ownerId: agentA.oid, teamId: teamA });
    const unassigned = await insertLead();
    const foreign = await insertLead({ ownerId: agentB.oid, teamId: teamB });
    expect(await codeOf(() => assignLead(managerA.actor, String(mine._id), agentB.id, meta))).toBe(
      'INVALID_ASSIGNEE',
    );
    expect(
      await codeOf(() => assignLead(managerA.actor, String(foreign._id), agentA.id, meta)),
    ).toBe('NOT_FOUND');
    expect(
      await codeOf(() => assignLead(managerA.actor, String(unassigned._id), agentA.id, meta)),
    ).toBe('OK');
    const manager2 = await makeActor(['SALES_MANAGER'], teamA);
    expect(
      await codeOf(() => assignLead(managerA.actor, String(mine._id), manager2.id, meta)),
    ).toBe('OK');
  });

  it('refuses assignees who are inactive, wrong role, or unknown', async () => {
    const lead = String((await insertLead())._id);
    const inactive = await makeUser({ roles: ['AGENT'], status: 'inactive' });
    const partner = await makeActor(['PARTNER']);
    for (const id of [String(inactive._id), partner.id, String(new Types.ObjectId()), 'x']) {
      expect(await codeOf(() => assignLead(admin.actor, lead, id, meta))).toBe('INVALID_ASSIGNEE');
    }
  });

  it('refuses a merged lead and a missing lead', async () => {
    const merged = await insertLead();
    await LeadModel.updateOne({ _id: merged._id }, { $set: { mergedInto: new Types.ObjectId() } });
    expect(await codeOf(() => assignLead(admin.actor, String(merged._id), agentA.id, meta))).toBe(
      'LEAD_MERGED',
    );
    expect(
      await codeOf(() => assignLead(admin.actor, String(new Types.ObjectId()), agentA.id, meta)),
    ).toBe('NOT_FOUND');
  });
});

describe('autoAssignLead', () => {
  it('uses the rules, and reports when nobody is available', async () => {
    const lead = String((await insertLead())._id);
    const res = await autoAssignLead(admin.actor, lead, meta);
    expect([agentA.id, agentB.id]).toContain(res.ownerId);
    await makeUser({ roles: ['ADMIN'] }); // admins are not in the automatic pool
    const { UserModel } = await import('../models/user.model');
    await UserModel.updateMany({ roles: 'AGENT' }, { $set: { status: 'inactive' } });
    expect(await codeOf(() => autoAssignLead(admin.actor, lead, meta))).toBe('NOT_FOUND');
  });
});

describe('bulkAssign', () => {
  it('assigns what it can and reports each failure by code', async () => {
    const ok1 = await insertLead();
    const ok2 = await insertLead();
    const merged = await insertLead();
    await LeadModel.updateOne({ _id: merged._id }, { $set: { mergedInto: new Types.ObjectId() } });
    const missing = String(new Types.ObjectId());
    const res = await bulkAssign(
      admin.actor,
      {
        leadIds: [String(ok1._id), String(merged._id), missing, String(ok2._id)],
        ownerId: agentA.id,
      },
      meta,
    );
    expect(res).toMatchObject({ assigned: 2, failed: 2 });
    expect(res.results.map((r) => [r.ok, r.error])).toEqual([
      [true, null],
      [false, 'LEAD_MERGED'],
      [false, 'NOT_FOUND'],
      [true, null],
    ]);
    expect(await LeadModel.countDocuments({ ownerId: agentA.oid })).toBe(2);
    expect(await auditActions({ action: 'lead.assigned' })).toHaveLength(2);
  });

  it('auto mode spreads leads over the agents', async () => {
    const ids = [];
    for (let i = 0; i < 10; i += 1) ids.push(String((await insertLead())._id));
    const res = await bulkAssign(admin.actor, { leadIds: ids, auto: true }, meta);
    expect(res.assigned).toBe(10);
    expect(await LeadModel.countDocuments({ ownerId: agentA.oid })).toBe(5);
    expect(await LeadModel.countDocuments({ ownerId: agentB.oid })).toBe(5);
  });

  it('rejects the whole call for a bad assignee or missing permission, before touching any lead', async () => {
    const lead = await insertLead();
    expect(
      await codeOf(() =>
        bulkAssign(agentA.actor, { leadIds: [String(lead._id)], ownerId: agentA.id }, meta),
      ),
    ).toBe('FORBIDDEN');
    const viewer = await makeActor(['VIEWER']);
    expect(
      await codeOf(() =>
        bulkAssign(admin.actor, { leadIds: [String(lead._id)], ownerId: viewer.id }, meta),
      ),
    ).toBe('INVALID_ASSIGNEE');
    expect((await LeadModel.findById(lead._id))?.ownerId).toBeNull();
  });

  it("a manager cannot pull another team's leads in through a bulk call", async () => {
    const foreign = await insertLead({ ownerId: agentB.oid, teamId: teamB });
    const res = await bulkAssign(
      managerA.actor,
      { leadIds: [String(foreign._id)], ownerId: agentA.id },
      meta,
    );
    expect(res.results[0]).toMatchObject({ ok: false, error: 'NOT_FOUND' });
    expect((await LeadModel.findById(foreign._id))?.ownerId?.toString()).toBe(agentB.id);
  });
});
