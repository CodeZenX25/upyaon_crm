import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PIPELINE, ERROR_CODES } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { signAccessToken } from '../../lib/auth/tokens';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { LeadModel } from '../../models/lead.model';
import { makeUser } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import { clearLeadData, initLeadModels, nextPhone } from '../../test/lead-helpers';
import { GET as assignmentGET, PUT as assignmentPUT } from './assignment-rules/route';
import { DELETE as filterDELETE } from './lead-filters/[id]/route';
import { GET as filtersGET, POST as filtersPOST } from './lead-filters/route';
import { POST as activitiesPOST, GET as activitiesGET } from './leads/[id]/activities/route';
import { POST as assignPOST } from './leads/[id]/assign/route';
import { POST as mergePOST } from './leads/[id]/merge/route';
import { DELETE as leadDELETE, GET as leadGET, PATCH as leadPATCH } from './leads/[id]/route';
import { POST as stagePOST } from './leads/[id]/stage/route';
import { POST as bulkPOST } from './leads/bulk-assign/route';
import { GET as leadsGET, POST as leadsPOST } from './leads/route';
import { GET as pipelineGET, PUT as pipelinePUT } from './pipeline/route';

interface Json {
  success: boolean;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  error: { code: string; message: string; details?: any } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
}
type Handler = (req: NextRequest, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;

const tokenFor = async (role: Role) => {
  const user = await makeUser({ roles: [role] });
  return {
    id: String(user._id),
    token: (await signAccessToken({ userId: String(user._id), sessionId: 's' })).token,
  };
};

interface Call {
  token?: string;
  id?: string;
  query?: string;
  body?: unknown;
  raw?: string;
}
const send = async (handler: Handler, method: string, c: Call = {}) => {
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const res = await handler(
    new NextRequest(`http://localhost/api/x${c.query ? `?${c.query}` : ''}`, {
      method,
      headers: {
        ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
      },
      body: hasBody ? (c.raw ?? JSON.stringify(c.body ?? {})) : undefined,
    }),
    c.id ? { params: Promise.resolve({ id: c.id }) } : undefined,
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

const newLead = (over: Record<string, unknown> = {}) => ({
  name: 'Rahim Mia',
  phones: [nextPhone()],
  ...over,
});

describe('authentication and the envelope', () => {
  const id = 'a'.repeat(24);
  const calls: Array<[string, Handler, string, Call]> = [
    ['GET /leads', leadsGET as Handler, 'GET', {}],
    ['POST /leads', leadsPOST as Handler, 'POST', { body: newLead() }],
    ['GET /leads/:id', leadGET as Handler, 'GET', { id }],
    ['PATCH /leads/:id', leadPATCH as Handler, 'PATCH', { id, body: { name: 'x' } }],
    ['DELETE /leads/:id', leadDELETE as Handler, 'DELETE', { id }],
    ['POST assign', assignPOST as Handler, 'POST', { id, body: { ownerId: id } }],
    ['POST stage', stagePOST as Handler, 'POST', { id, body: { stage: 'contacted' } }],
    ['POST merge', mergePOST as Handler, 'POST', { id, body: { sourceId: id } }],
    ['GET activities', activitiesGET as Handler, 'GET', { id }],
    ['POST activities', activitiesPOST as Handler, 'POST', { id, body: { type: 'call' } }],
    ['POST bulk-assign', bulkPOST as Handler, 'POST', { body: { leadIds: [id], auto: true } }],
    ['GET filters', filtersGET as Handler, 'GET', {}],
    ['GET pipeline', pipelineGET as Handler, 'GET', {}],
    ['GET assignment-rules', assignmentGET as Handler, 'GET', {}],
  ];
  it.each(calls)('%s without a token is 401', async (_n, h, m, c) => {
    const res = await send(h, m, c);
    expect(res.status).toBe(401);
    expect(res.json).toMatchObject({
      success: false,
      data: null,
      error: { code: ERROR_CODES.UNAUTHORIZED },
    });
  });
});

describe('create, duplicate and validation over HTTP', () => {
  it('201 for a new lead, 200 with duplicate:true for the same phone, and the envelope shape', async () => {
    const { token } = await tokenFor('ADMIN');
    const body = newLead({ phones: ['+880 1718-203040'] });
    const created = await send(leadsPOST as Handler, 'POST', { token, body });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({
      success: true,
      error: null,
      data: { duplicate: false, lead: { stage: 'new', primaryPhone: '+8801718203040' } },
    });
    const again = await send(leadsPOST as Handler, 'POST', {
      token,
      body: newLead({ phones: ['01718203040'] }),
    });
    expect(again.status).toBe(200);
    expect(again.json.data).toMatchObject({
      duplicate: true,
      lead: { id: created.json.data.lead.id },
    });
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('rejects a bad phone with 422 and the path of the bad entry; unknown fields are ignored', async () => {
    const { token } = await tokenFor('ADMIN');
    const res = await send(leadsPOST as Handler, 'POST', {
      token,
      body: newLead({ phones: ['01718203040', '12345'] }),
    });
    expect(res.status).toBe(422);
    expect(res.json.error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(JSON.stringify(res.json.error?.details)).toContain('phones');
    const ignored = await send(leadsPOST as Handler, 'POST', {
      token,
      body: newLead({ stage: 'sold', ownerId: undefined, createdBy: 'x' }),
    });
    expect(ignored.status).toBe(201);
    expect(ignored.json.data.lead.stage).toBe('new');
  });

  it('rejects NoSQL operators and malformed JSON', async () => {
    const { token } = await tokenFor('ADMIN');
    expect(
      (await send(leadsPOST as Handler, 'POST', { token, body: newLead({ name: { $ne: '' } }) }))
        .status,
    ).toBe(400);
    expect(
      (await send(leadsPOST as Handler, 'POST', { token, raw: '{nope' })).json.error?.code,
    ).toBe(ERROR_CODES.INVALID_JSON);
    expect(
      (await send(leadsGET as Handler, 'GET', { token, query: 'filter[$where]=1' })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it('a concurrent duplicate create over HTTP makes one lead', async () => {
    const { token } = await tokenFor('ADMIN');
    const body = newLead();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => send(leadsPOST as Handler, 'POST', { token, body })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(7);
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('VIEWER and MARKETING get 403', async () => {
    for (const role of ['VIEWER', 'MARKETING'] as const) {
      const { token } = await tokenFor(role);
      expect((await send(leadsPOST as Handler, 'POST', { token, body: newLead() })).status).toBe(
        403,
      );
    }
  });
});

describe('a lead through its whole life over HTTP', () => {
  it('create, assign, log a call, move through stages, merge, list, delete', async () => {
    const admin = await tokenFor('ADMIN');
    const agent = await tokenFor('AGENT');
    const created = await send(leadsPOST as Handler, 'POST', {
      token: admin.token,
      body: newLead({ autoAssign: false }),
    });
    const id = created.json.data.lead.id as string;

    expect(
      (
        await send(assignPOST as Handler, 'POST', {
          token: admin.token,
          id,
          body: { ownerId: agent.id },
        })
      ).json.data.ownerId,
    ).toBe(agent.id);

    const call = await send(activitiesPOST as Handler, 'POST', {
      token: agent.token,
      id,
      body: { type: 'call', outcome: 'connected', durationSeconds: 90 },
    });
    expect(call.status).toBe(201);
    expect(
      (await send(activitiesGET as Handler, 'GET', { token: agent.token, id })).json.data.total,
    ).toBe(1);

    const bad = await send(stagePOST as Handler, 'POST', {
      token: agent.token,
      id,
      body: { stage: 'sold' },
    });
    expect(bad.status).toBe(409);
    expect(bad.json.error).toMatchObject({
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      details: { allowed: ['contacted', 'lost', 'nurture'] },
    });
    const contacted = await send(stagePOST as Handler, 'POST', {
      token: agent.token,
      id,
      body: { stage: 'contacted' },
    });
    expect(contacted.json.data.stage).toBe('contacted');
    const missing = await send(stagePOST as Handler, 'POST', {
      token: agent.token,
      id,
      body: { stage: 'qualified' },
    });
    expect(missing.status).toBe(422);
    expect(missing.json.error).toMatchObject({
      code: ERROR_CODES.STAGE_REQUIREMENTS_NOT_MET,
      details: { missing: ['budgetMax', 'projectInterestIds'] },
    });

    const detail = await send(leadGET as Handler, 'GET', { token: agent.token, id });
    expect(detail.json.data.stageHistory.map((h: { to: string }) => h.to)).toEqual([
      'new',
      'contacted',
    ]);

    const other = await send(leadsPOST as Handler, 'POST', { token: admin.token, body: newLead() });
    const merged = await send(mergePOST as Handler, 'POST', {
      token: admin.token,
      id,
      body: { sourceId: other.json.data.lead.id },
    });
    expect(merged.json.data.phones).toHaveLength(2);
    expect((await send(leadsGET as Handler, 'GET', { token: admin.token })).json.data.total).toBe(
      1,
    );
    expect(
      (await send(mergePOST as Handler, 'POST', { token: agent.token, id, body: { sourceId: id } }))
        .status,
    ).toBe(403);

    expect((await send(leadDELETE as Handler, 'DELETE', { token: agent.token, id })).status).toBe(
      403,
    );
    expect((await send(leadDELETE as Handler, 'DELETE', { token: admin.token, id })).status).toBe(
      200,
    );
    expect((await send(leadGET as Handler, 'GET', { token: admin.token, id })).status).toBe(404);
  });

  it('bulk assign reports per-lead results', async () => {
    const admin = await tokenFor('ADMIN');
    const agent = await tokenFor('AGENT');
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1)
      ids.push(
        (
          await send(leadsPOST as Handler, 'POST', {
            token: admin.token,
            body: newLead({ autoAssign: false }),
          })
        ).json.data.lead.id,
      );
    const res = await send(bulkPOST as Handler, 'POST', {
      token: admin.token,
      body: { leadIds: [...ids, 'b'.repeat(24)], ownerId: agent.id },
    });
    expect(res.json.data).toMatchObject({ assigned: 3, failed: 1 });
    expect(
      (await send(bulkPOST as Handler, 'POST', { token: admin.token, body: { leadIds: ids } }))
        .status,
    ).toBe(422);
  });
});

describe('visibility over HTTP', () => {
  it('an agent lists and opens only their own leads; others are 404, not 403', async () => {
    const admin = await tokenFor('ADMIN');
    const a1 = await tokenFor('AGENT');
    const a2 = await tokenFor('AGENT');
    const mine = (await send(leadsPOST as Handler, 'POST', { token: a1.token, body: newLead() }))
      .json.data.lead.id;
    const theirs = (await send(leadsPOST as Handler, 'POST', { token: a2.token, body: newLead() }))
      .json.data.lead.id;
    expect(
      (await send(leadsGET as Handler, 'GET', { token: a1.token })).json.data.items.map(
        (l: { id: string }) => l.id,
      ),
    ).toEqual([mine]);
    expect((await send(leadGET as Handler, 'GET', { token: a1.token, id: theirs })).status).toBe(
      404,
    );
    expect((await send(leadGET as Handler, 'GET', { token: admin.token, id: theirs })).status).toBe(
      200,
    );
    expect(
      (
        await send(leadPATCH as Handler, 'PATCH', {
          token: a1.token,
          id: theirs,
          body: { name: 'x' },
        })
      ).status,
    ).toBe(404);
  });

  it("a duplicate of someone else's lead reveals nothing", async () => {
    const a1 = await tokenFor('AGENT');
    const a2 = await tokenFor('AGENT');
    const phone = nextPhone();
    await send(leadsPOST as Handler, 'POST', {
      token: a1.token,
      body: newLead({ phones: [phone] }),
    });
    const res = await send(leadsPOST as Handler, 'POST', {
      token: a2.token,
      body: newLead({ phones: [phone] }),
    });
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ lead: null, duplicate: true });
  });
});

describe('list query over HTTP', () => {
  it('filters, sorts, searches and applies saved filters', async () => {
    const { token } = await tokenFor('ADMIN');
    for (const [name, source] of [
      ['Alice', 'website'],
      ['Bob', 'partner'],
      ['Alina', 'website'],
    ] as const)
      await send(leadsPOST as Handler, 'POST', { token, body: newLead({ name, source }) });
    const q = async (query: string) =>
      (await send(leadsGET as Handler, 'GET', { token, query })).json;
    expect(
      (await q('filter[source]=website&sort=name')).data.items.map((l: { name: string }) => l.name),
    ).toEqual(['Alice', 'Alina']);
    expect((await q('search=bo')).data.total).toBe(1);
    expect((await q('filter[stage]=bogus')).error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect((await q('pageSize=500')).error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const saved = await send(filtersPOST as Handler, 'POST', {
      token,
      body: { name: 'Web', query: 'filter[source]=website' },
    });
    expect(saved.status).toBe(201);
    expect((await q(`savedFilterId=${saved.json.data.id}`)).data.total).toBe(2);
    expect(
      (
        await send(filtersPOST as Handler, 'POST', {
          token,
          body: { name: 'Web', query: 'filter[source]=website' },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await send(filtersPOST as Handler, 'POST', {
          token,
          body: { name: 'Bad', query: 'filter[secret]=1' },
        })
      ).status,
    ).toBe(422);
    expect((await send(filtersGET as Handler, 'GET', { token })).json.data).toHaveLength(1);
    expect(
      (await send(filterDELETE as Handler, 'DELETE', { token, id: saved.json.data.id })).status,
    ).toBe(200);
    expect(
      (await send(filterDELETE as Handler, 'DELETE', { token, id: saved.json.data.id })).status,
    ).toBe(404);
  });
});

describe('pipeline and assignment settings over HTTP', () => {
  it('everyone with lead:read sees the pipeline, only settings managers change it', async () => {
    const admin = await tokenFor('ADMIN');
    const agent = await tokenFor('AGENT');
    const got = await send(pipelineGET as Handler, 'GET', { token: agent.token });
    expect(got.json.data.stages.map((s: { key: string }) => s.key)).toEqual(
      DEFAULT_PIPELINE.stages.map((s) => s.key),
    );
    expect(
      (await send(pipelinePUT as Handler, 'PUT', { token: agent.token, body: DEFAULT_PIPELINE }))
        .status,
    ).toBe(403);
    expect(
      (await send(pipelinePUT as Handler, 'PUT', { token: admin.token, body: { stages: [] } }))
        .status,
    ).toBe(422);
    expect(
      (await send(pipelinePUT as Handler, 'PUT', { token: admin.token, body: DEFAULT_PIPELINE }))
        .status,
    ).toBe(200);
  });

  it('assignment rules: validation and permissions', async () => {
    const admin = await tokenFor('ADMIN');
    const manager = await tokenFor('SALES_MANAGER');
    const cfg = { enabled: true, defaultStrategy: 'by_load', rules: [] };
    expect(
      (await send(assignmentPUT as Handler, 'PUT', { token: manager.token, body: cfg })).status,
    ).toBe(403);
    expect(
      (
        await send(assignmentPUT as Handler, 'PUT', {
          token: admin.token,
          body: { ...cfg, defaultStrategy: 'random' },
        })
      ).status,
    ).toBe(422);
    const bad = { ...cfg, rules: [{ name: 'x', strategy: 'by_project' }] };
    expect(
      (await send(assignmentPUT as Handler, 'PUT', { token: admin.token, body: bad })).status,
    ).toBe(422);
    expect(
      (await send(assignmentPUT as Handler, 'PUT', { token: admin.token, body: cfg })).status,
    ).toBe(200);
    expect(
      (await send(assignmentGET as Handler, 'GET', { token: manager.token })).json.data
        .defaultStrategy,
    ).toBe('by_load');
  });
});
