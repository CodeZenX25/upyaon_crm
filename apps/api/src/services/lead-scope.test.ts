import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasPermission } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { addActivity, listActivities } from './lead-activity.service';
import { canAccessLead, leadScopeFilter } from './lead-access';
import { changeLeadStage } from './lead-stage.service';
import { deleteLead, getLead, listLeads, updateLead } from './lead.service';

/**
 * Role-scope leakage. Two teams, a lead in each, an unassigned lead, a lead a partner referred.
 * For every role: which leads can it list, read, change? Anything outside must look like it does not exist.
 */
const teamA = new Types.ObjectId();
const teamB = new Types.ObjectId();
const L: Record<string, string> = {};
const who: Record<string, TestActor> = {};

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
  await clearLeadData();
  who.admin = await makeActor(['ADMIN']);
  who.marketing = await makeActor(['MARKETING']);
  who.viewerA = await makeActor(['VIEWER'], teamA);
  who.managerA = await makeActor(['SALES_MANAGER'], teamA);
  who.managerNoTeam = await makeActor(['SALES_MANAGER']);
  who.agentA1 = await makeActor(['AGENT'], teamA);
  who.agentA2 = await makeActor(['AGENT'], teamA);
  who.agentB = await makeActor(['AGENT'], teamB);
  who.partner = await makeActor(['PARTNER'], teamA);

  const lead = async (key: string, over: Parameters<typeof insertLead>[0]) => {
    L[key] = String((await insertLead({ name: key, ...over }))._id);
  };
  await lead('a1', { ownerId: who.agentA1?.oid, teamId: teamA });
  await lead('a2', { ownerId: who.agentA2?.oid, teamId: teamA });
  await lead('b', { ownerId: who.agentB?.oid, teamId: teamB });
  await lead('unassigned', {});
  await lead('referral', { ownerId: who.agentB?.oid, teamId: teamB, createdBy: who.partner?.oid });
});
afterAll(closeTestDb);

const names = async (key: string) =>
  (await listLeads(who[key]?.actor as never, new URLSearchParams('pageSize=100'))).items
    .map((l) => l.name)
    .sort();

describe('who sees which leads in a list', () => {
  it.each([
    ['admin', ['a1', 'a2', 'b', 'referral', 'unassigned']],
    ['marketing', ['a1', 'a2', 'b', 'referral', 'unassigned']],
    ['managerA', ['a1', 'a2', 'unassigned']],
    ['viewerA', ['a1', 'a2']],
    ['agentA1', ['a1']],
    ['agentA2', ['a2']],
    ['agentB', ['b', 'referral']],
    ['partner', ['referral']],
    ['managerNoTeam', []],
  ])('%s', async (key, expected) => {
    expect(await names(key)).toEqual(expected);
  });
});

describe('what a person cannot see looks like it does not exist', () => {
  const NOT_VISIBLE: Array<[string, string[]]> = [
    ['managerA', ['b', 'referral']],
    ['viewerA', ['b', 'referral', 'unassigned']],
    ['agentA1', ['a2', 'b', 'unassigned', 'referral']],
    ['agentB', ['a1', 'a2', 'unassigned']],
    ['partner', ['a1', 'a2', 'b', 'unassigned']],
    ['managerNoTeam', ['a1', 'a2', 'b', 'unassigned', 'referral']],
  ];
  const cases = NOT_VISIBLE.flatMap(([w, leads]) => leads.map((l) => [w, l] as const));

  it.each(cases)('%s cannot reach lead %s by any route', async (w, key) => {
    const a = who[w]?.actor as never;
    const id = L[key] as string;
    expect(await codeOf(() => getLead(a, id))).toBe('NOT_FOUND');
    expect(await codeOf(() => listActivities(a, id, new URLSearchParams()))).toBe('NOT_FOUND');
    // Without lead:update the permission check answers first; with it, scope hides the lead.
    const writes = hasPermission(who[w]?.actor.roles ?? [], 'lead:update')
      ? 'NOT_FOUND'
      : 'FORBIDDEN';
    expect(await codeOf(() => updateLead(a, id, { name: 'hacked' }, meta))).toBe(writes);
    expect(await codeOf(() => changeLeadStage(a, id, { stage: 'contacted' }, meta))).toBe(writes);
    expect(await codeOf(() => addActivity(a, id, { type: 'note', summary: 'x' }))).toBe(writes);
    expect(await codeOf(() => deleteLead(a, id, meta))).toMatch(/NOT_FOUND|FORBIDDEN/);
  });

  it('a client filter cannot widen the scope', async () => {
    const agent = who.agentA1?.actor as never;
    const q = (s: string) => listLeads(agent, new URLSearchParams(s));
    expect((await q(`filter[ownerId]=${who.agentA2?.id}`)).total).toBe(0);
    expect((await q(`filter[teamId]=${teamB}`)).total).toBe(0);
    expect((await q('unassigned=true')).total).toBe(0);
    expect((await q('search=b')).total).toBe(0);
    expect((await q('search=a')).items.map((l) => l.name)).toEqual(['a1']);
  });

  it('a saved filter is applied on top of scope, not instead of it', async () => {
    const { createSavedFilter } = await import('./lead-filter.service');
    const saved = await createSavedFilter(who.agentA1?.actor as never, {
      name: 'all new',
      query: 'filter[stage]=new',
    });
    const res = await listLeads(
      who.agentA1?.actor as never,
      new URLSearchParams(`savedFilterId=${saved.id}`),
    );
    expect(res.items.map((l) => l.name)).toEqual(['a1']);
  });
});

describe('what each role may do with a lead it CAN see', () => {
  it('permission matrix', async () => {
    const id = L.a1 as string;
    const run = async (w: string) => {
      const a = who[w]?.actor as never;
      return {
        read: await codeOf(() => getLead(a, id)),
        update: await codeOf(() => updateLead(a, id, { score: 5 }, meta)),
        note: await codeOf(() => addActivity(a, id, { type: 'note', summary: 'n' })),
      };
    };
    expect(await run('admin')).toEqual({ read: 'OK', update: 'OK', note: 'OK' });
    expect(await run('agentA1')).toEqual({ read: 'OK', update: 'OK', note: 'OK' });
    expect(await run('managerA')).toEqual({ read: 'OK', update: 'OK', note: 'OK' });
    expect(await run('marketing')).toEqual({ read: 'OK', update: 'FORBIDDEN', note: 'FORBIDDEN' });
    expect(await run('viewerA')).toEqual({ read: 'OK', update: 'FORBIDDEN', note: 'FORBIDDEN' });
  });
});

describe('scope helpers agree with each other', () => {
  const roles: Role[][] = [
    ['ADMIN'],
    ['MARKETING'],
    ['SALES_MANAGER'],
    ['AGENT'],
    ['PARTNER'],
    ['VIEWER'],
  ];
  it('canAccessLead matches leadScopeFilter for every role and lead', async () => {
    const { LeadModel } = await import('../models/lead.model');
    for (const w of Object.keys(who)) {
      const actor = who[w]?.actor as never;
      const visible = new Set(
        (await LeadModel.find(leadScopeFilter(actor))).map((d) => String(d._id)),
      );
      for (const doc of await LeadModel.find({})) {
        expect(canAccessLead(actor, doc), `${w} ${doc.name}`).toBe(visible.has(String(doc._id)));
      }
    }
    expect(roles.length).toBe(6);
  });
});
