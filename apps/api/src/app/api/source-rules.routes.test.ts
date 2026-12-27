import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '@re-crm/shared';
import { signAccessToken } from '../../lib/auth/tokens';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { makeUser } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import { clearLeadData, initLeadModels, leadInput, makeActor } from '../../test/lead-helpers';
import { createLead } from '../../services/lead.service';
import { POST as markRead } from './notifications/read/route';
import { GET as notifications } from './notifications/route';
import { GET as report } from './reports/agent-sources/route';
import { DELETE as remove, PATCH as patch } from './source-rules/[id]/route';
import { POST as assignExisting } from './source-rules/assign-existing/route';
import { GET as list, POST as create } from './source-rules/route';
import { GET as sources } from './source-rules/sources/route';
import { GET as unmatched } from './source-rules/unmatched/route';
import { PUT as leave } from './users/[id]/leave/route';

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
interface Json {
  success: boolean;
  data: Record<string, unknown> & { id: string; items: Array<Record<string, unknown>> };
  error: { code: string } | null;
}
const tokenOf = async (userId: string) => (await signAccessToken({ userId, sessionId: 's' })).token;
const tokenFor = async (role: Role) => tokenOf(String((await makeUser({ roles: [role] }))._id));
const send = async (
  handler: unknown,
  method: string,
  o: { token?: string; id?: string; body?: unknown; query?: string } = {},
) => {
  const res = await (handler as Handler)(
    new NextRequest(`http://localhost/api/x?${o.query ?? ''}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      },
      ...(o.body ? { body: JSON.stringify(o.body) } : {}),
    }),
    { params: Promise.resolve({ id: o.id ?? '' }) },
  );
  return { status: res.status, json: (await res.json()) as Json };
};

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearLeadData();
  setRateLimiter(new MemoryRateLimiter());
});

describe('source rule endpoints', () => {
  it('create, list, change, delete; a lead then follows the rule and its owner is told', async () => {
    const token = await tokenFor('ADMIN');
    const agent = await makeActor(['AGENT']);
    const body = { matchType: 'AD', metaId: 'ag:42', agentId: agent.id, fallback: 'UNASSIGNED' };
    const made = await send(create, 'POST', { token, body });
    expect(made.status).toBe(201);
    expect(made.json.data).toMatchObject({ metaId: '42', priority: 100, active: true });
    const { id } = made.json.data;

    const admin = await makeActor(['ADMIN']);
    await createLead(admin.actor, leadInput({ attribution: { adId: '42', adName: 'Ad' } }), {
      ip: '::1',
    });
    const mine = await tokenOf(agent.id);
    const inbox = await send(notifications, 'GET', { token: mine });
    expect(inbox.json.data).toMatchObject({ unread: 1, items: [{ type: 'lead.assigned' }] });
    expect((await send(markRead, 'POST', { token: mine, body: {} })).json.data).toEqual({
      read: 1,
    });

    const picks = await send(sources, 'GET', { token, query: 'matchType=AD' });
    expect(picks.json.data).toEqual([{ metaId: '42', name: 'Ad', campaignName: null }]);
    expect((await send(sources, 'GET', { token, query: 'matchType=X' })).status).toBe(422);
    const rows = await send(report, 'GET', { token, query: 'by=AD&days=30' });
    expect(rows.json.data.items).toMatchObject([{ agentId: agent.id, leads: 1 }]);
    expect((await send(unmatched, 'GET', { token })).json.data.items).toEqual([]);

    const off = await send(patch, 'PATCH', { token, id, body: { active: false } });
    expect(off.json.data).toMatchObject({ active: false });
    expect((await send(unmatched, 'GET', { token })).json.data.items).toMatchObject([
      { metaId: '42', leads: 1, unassigned: 0 },
    ]);
    expect((await send(remove, 'DELETE', { token, id })).status).toBe(200);
    expect((await send(list, 'GET', { token })).json.data.items).toEqual([]);
  });

  it('assigning existing leads only counts unless dryRun is false', async () => {
    const token = await tokenFor('ADMIN');
    const agent = await makeActor(['AGENT']);
    const body = { matchType: 'AD', metaId: '42', agentId: agent.id };
    expect((await send(assignExisting, 'POST', { token, body })).json.data).toEqual({
      dryRun: true,
      matched: 0,
      assigned: 0,
    });
  });

  it('refuses bad input, no token and other roles', async () => {
    const admin = await tokenFor('ADMIN');
    const agent = await makeActor(['AGENT']);
    const good = { matchType: 'AD', metaId: '42', agentId: agent.id, fallback: 'MANAGER' };
    for (const body of [
      { ...good, metaId: 'x' },
      { ...good, fallback: 'X' },
      { ...good, agentId: '1' },
      { ...good, priority: 0 },
      { ...good, validTo: 'tomorrow' },
    ])
      expect((await send(create, 'POST', { token: admin, body })).status).toBe(422);
    expect((await send(create, 'POST', { body: good })).status).toBe(401);
    expect((await send(notifications, 'GET')).status).toBe(401);
    const token = await tokenOf(agent.id);
    const id = agent.id;
    for (const [handler, method, body] of [
      [create, 'POST', good],
      [list, 'GET', undefined],
      [patch, 'PATCH', { active: false }],
      [remove, 'DELETE', undefined],
      [unmatched, 'GET', undefined],
      [assignExisting, 'POST', good],
      [report, 'GET', undefined],
      [leave, 'PUT', { until: null }],
    ] as const)
      expect((await send(handler, method, { token, id, body })).status).toBe(403);
  });

  it('sets and ends a leave', async () => {
    const token = await tokenFor('ADMIN');
    const { id } = await makeActor(['AGENT']);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const on = await send(leave, 'PUT', { token, id, body: { until } });
    expect(on.json.data).toMatchObject({ onLeaveUntil: until });
    const off = await send(leave, 'PUT', { token, id, body: { until: null } });
    expect(off.json.data).toMatchObject({ onLeaveUntil: null });
  });
});
