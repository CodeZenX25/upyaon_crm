import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AssignmentConfigBody } from '@re-crm/shared';
import { LeadModel } from '../models/lead.model';
import { UserModel } from '../models/user.model';
import { auditActions, makeUser, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import {
  getAssignmentConfig,
  getAssignmentRules,
  pickAssignee,
  updateAssignmentRules,
} from './assignment.service';

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);

let admin: TestActor;
beforeEach(async () => {
  await clearLeadData();
  admin = await makeActor(['ADMIN']);
});

const agents = (n: number, teamId: Types.ObjectId | null = null) =>
  Promise.all(Array.from({ length: n }, () => makeUser({ roles: ['AGENT'], teamId })));
const ctx = (
  over: Partial<{
    source: 'website' | 'partner' | 'meta_lead_ad';
    projectInterestIds: string[];
  }> = {},
) => ({
  source: over.source ?? ('website' as const),
  projectInterestIds: over.projectInterestIds ?? [],
});
const config = (over: Partial<AssignmentConfigBody>): AssignmentConfigBody => ({
  enabled: true,
  defaultStrategy: 'round_robin',
  rules: [],
  ...over,
});
const tally = (ids: Array<string | undefined>) => {
  const m = new Map<string, number>();
  for (const id of ids) if (id) m.set(id, (m.get(id) ?? 0) + 1);
  return m;
};
const spread = (m: Map<string, number>) => Math.max(...m.values()) - Math.min(...m.values());

describe('round robin', () => {
  it('fairness: 1,000 simulated leads over 7 agents differ by at most one lead', async () => {
    const pool = await agents(7);
    const picks: string[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const a = await pickAssignee(ctx());
      picks.push(String(a?.ownerId));
    }
    const counts = tally(picks);
    expect(counts.size).toBe(7);
    expect(spread(counts)).toBeLessThanOrEqual(1);
    expect([...counts.keys()].sort()).toEqual(pool.map((u) => String(u._id)).sort());
    expect(Math.min(...counts.values())).toBe(142); // 1000 / 7 = 142.86
  });

  it('is fair under concurrency: 200 picks at once over 8 agents are exactly 25 each', async () => {
    await agents(8);
    const picks = await Promise.all(Array.from({ length: 200 }, () => pickAssignee(ctx())));
    const counts = tally(picks.map((p) => String(p?.ownerId)));
    expect([...counts.values()]).toEqual(Array(8).fill(25));
  });

  it('skips inactive users, non-agents and invited users', async () => {
    const [a] = await agents(1);
    await makeUser({ roles: ['AGENT'], status: 'inactive' });
    await makeUser({ roles: ['AGENT'], status: 'invited' });
    await makeUser({ roles: ['VIEWER'] });
    await makeUser({ roles: ['SALES_MANAGER'] });
    const picks = await Promise.all(Array.from({ length: 5 }, () => pickAssignee(ctx())));
    expect(new Set(picks.map((p) => String(p?.ownerId)))).toEqual(new Set([String(a?._id)]));
  });

  it('carries the agent team into the pick', async () => {
    const team = new Types.ObjectId();
    await agents(1, team);
    expect((await pickAssignee(ctx()))?.teamId).toEqual(team);
  });

  it('returns null with nobody to choose from', async () => {
    expect(await pickAssignee(ctx())).toBeNull();
  });
});

describe('rules', () => {
  it('the first matching rule wins and has its own counter', async () => {
    const [a1, a2, a3] = await agents(3);
    await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'Partners',
            enabled: true,
            strategy: 'round_robin',
            match: { sources: ['partner'] },
            agentIds: [String(a1?._id)],
            teamId: null,
            maxOpenLeads: null,
          },
          {
            name: 'Disabled',
            enabled: false,
            strategy: 'round_robin',
            match: {},
            agentIds: [String(a2?._id)],
            teamId: null,
            maxOpenLeads: null,
          },
        ],
      }),
      meta,
    );
    for (let i = 0; i < 3; i += 1) {
      expect(String((await pickAssignee(ctx({ source: 'partner' })))?.ownerId)).toBe(
        String(a1?._id),
      );
    }
    const other = await Promise.all(Array.from({ length: 30 }, () => pickAssignee(ctx())));
    expect(other[0]?.via).toBe('default');
    expect(new Set(other.map((p) => String(p?.ownerId)))).toEqual(
      new Set([String(a1?._id), String(a2?._id), String(a3?._id)]),
    );
  });

  it('by_project sends interested leads to that project team only', async () => {
    const [a1, a2, a3] = await agents(3);
    const project = String(new Types.ObjectId());
    await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'Sky Heights',
            enabled: true,
            strategy: 'by_project',
            match: { projectIds: [project] },
            agentIds: [String(a1?._id), String(a2?._id)],
            teamId: null,
            maxOpenLeads: null,
          },
        ],
      }),
      meta,
    );
    const picks = await Promise.all(
      Array.from({ length: 40 }, () => pickAssignee(ctx({ projectInterestIds: [project] }))),
    );
    const counts = tally(picks.map((p) => String(p?.ownerId)));
    expect(counts.has(String(a3?._id))).toBe(false);
    expect(counts.get(String(a1?._id))).toBe(20);
    expect(picks[0]?.via).toBe('rule:Sky Heights');
    const unrelated = await pickAssignee(
      ctx({ projectInterestIds: [String(new Types.ObjectId())] }),
    );
    expect(unrelated?.via).toBe('default');
  });

  it('a manual rule (or default) leaves the lead unassigned; the master switch stops everything', async () => {
    await agents(2);
    await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'Hand picked',
            enabled: true,
            strategy: 'manual',
            match: { sources: ['partner'] },
            agentIds: [],
            teamId: null,
            maxOpenLeads: null,
          },
        ],
      }),
      meta,
    );
    expect(await pickAssignee(ctx({ source: 'partner' }))).toBeNull();
    expect(await pickAssignee(ctx())).not.toBeNull();
    await updateAssignmentRules(admin.actor, config({ defaultStrategy: 'manual' }), meta);
    expect(await pickAssignee(ctx())).toBeNull();
    await updateAssignmentRules(admin.actor, config({ enabled: false }), meta);
    expect(await pickAssignee(ctx())).toBeNull();
  });

  it('a team rule only uses agents of that team', async () => {
    const team = new Types.ObjectId();
    const inTeam = await agents(2, team);
    await agents(3);
    await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'Team A',
            enabled: true,
            strategy: 'round_robin',
            match: {},
            agentIds: [],
            teamId: String(team),
            maxOpenLeads: null,
          },
        ],
      }),
      meta,
    );
    const picks = await Promise.all(Array.from({ length: 10 }, () => pickAssignee(ctx())));
    expect(new Set(picks.map((p) => String(p?.ownerId)))).toEqual(
      new Set(inTeam.map((u) => String(u._id))),
    );
  });
});

describe('by load', () => {
  it('fairness: 1,000 simulated leads over 6 agents, with different starting loads, end within one lead of each other', async () => {
    const pool = await agents(6);
    await updateAssignmentRules(admin.actor, config({ defaultStrategy: 'by_load' }), meta);
    // Uneven start: agent i already has i open leads.
    for (const [i, u] of pool.entries())
      for (let k = 0; k < i; k += 1) await insertLead({ ownerId: u._id });
    const startingTotal = 0 + 1 + 2 + 3 + 4 + 5;
    for (let i = 0; i < 1000; i += 1) {
      const pick = await pickAssignee(ctx());
      await insertLead({ ownerId: pick?.ownerId });
    }
    const rows = await LeadModel.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $group: { _id: '$ownerId', n: { $sum: 1 } } },
    ]);
    expect(rows.reduce((s, r) => s + r.n, 0)).toBe(1000 + startingTotal);
    const counts = rows.map((r) => r.n);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  }, 120_000);

  it('closed leads do not count as load', async () => {
    const [a, b] = await agents(2);
    await updateAssignmentRules(admin.actor, config({ defaultStrategy: 'by_load' }), meta);
    for (let i = 0; i < 5; i += 1) await insertLead({ ownerId: a?._id, stage: 'sold' });
    await insertLead({ ownerId: b?._id, stage: 'new' });
    const aId = [a, b].map((u) => String(u?._id)).sort()[0];
    const pick = await pickAssignee(ctx());
    // a has 0 open leads, b has 1
    expect(String(pick?.ownerId)).toBe(String(a?._id));
    expect(aId).toBeDefined();
  });

  it('maxOpenLeads skips full agents, and returns null when everyone is full', async () => {
    const [a, b] = await agents(2);
    await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'Capped',
            enabled: true,
            strategy: 'by_load',
            match: {},
            agentIds: [],
            teamId: null,
            maxOpenLeads: 2,
          },
        ],
      }),
      meta,
    );
    await insertLead({ ownerId: a?._id });
    await insertLead({ ownerId: a?._id });
    expect(String((await pickAssignee(ctx()))?.ownerId)).toBe(String(b?._id));
    await insertLead({ ownerId: b?._id });
    await insertLead({ ownerId: b?._id });
    expect(await pickAssignee(ctx())).toBeNull();
  });
});

describe('configuration', () => {
  it('defaults when nothing is saved; rules get stable ids; changes are audited', async () => {
    expect(await getAssignmentConfig()).toMatchObject({
      enabled: true,
      defaultStrategy: 'round_robin',
      rules: [],
    });
    const saved = await updateAssignmentRules(
      admin.actor,
      config({
        rules: [
          {
            name: 'R',
            enabled: true,
            strategy: 'round_robin',
            match: {},
            agentIds: [],
            teamId: null,
            maxOpenLeads: null,
          },
        ],
      }),
      meta,
    );
    expect(saved.rules[0]?.id).toBeTruthy();
    expect((await getAssignmentConfig()).rules[0]?.id).toBe(saved.rules[0]?.id);
    expect(await auditActions({ action: 'assignment_rules.updated' })).toEqual([
      'assignment_rules.updated',
    ]);
  });

  it('reading needs lead:assign, writing needs settings:manage', async () => {
    const agent = await makeActor(['AGENT']);
    const manager = await makeActor(['SALES_MANAGER']);
    expect(await codeOf(() => getAssignmentRules(agent.actor))).toBe('FORBIDDEN');
    expect(await codeOf(() => getAssignmentRules(manager.actor))).toBe('OK');
    expect(await codeOf(() => updateAssignmentRules(manager.actor, config({}), meta))).toBe(
      'FORBIDDEN',
    );
  });

  it('a corrupted stored config falls back to the default instead of breaking assignment', async () => {
    const { AssignmentConfigModel } = await import('../models/lead-config.model');
    await AssignmentConfigModel.collection.insertOne({
      key: 'default',
      enabled: true,
      defaultStrategy: 'nonsense',
      rules: [],
    });
    expect((await getAssignmentConfig()).defaultStrategy).toBe('round_robin');
    expect(await UserModel.countDocuments({})).toBeGreaterThan(0);
  });
});
