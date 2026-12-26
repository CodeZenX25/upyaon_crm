import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, UNIT_CSV_TEMPLATE } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { resetConfigCache } from '../../config';
import { signAccessToken } from '../../lib/auth/tokens';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { UnitModel } from '../../models/unit.model';
import { makeUser } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import {
  clearInventoryData,
  initInventoryModels,
  makeBlock,
  makeProject,
  makeUnit,
} from '../../test/inventory-helpers';
import { GET as blocksGET, POST as blocksPOST } from './projects/[id]/blocks/route';
import { DELETE as blockDELETE, PATCH as blockPATCH } from './blocks/[id]/route';
import { GET as statsGET } from './inventory/stats/route';
import {
  DELETE as projectDELETE,
  GET as projectGET,
  PATCH as projectPATCH,
} from './projects/[id]/route';
import { POST as importPOST } from './projects/[id]/units/import/route';
import { GET as projectsGET, POST as projectsPOST } from './projects/route';
import { GET as unitsGET, POST as unitsPOST } from './projects/[id]/units/route';
import { POST as holdPOST } from './units/[id]/hold/route';
import { POST as releasePOST } from './units/[id]/release/route';
import { DELETE as unitDELETE, GET as unitGET, PATCH as unitPATCH } from './units/[id]/route';
import { POST as statusPOST } from './units/[id]/status/route';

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
  raw?: BodyInit;
  type?: string;
  headers?: Record<string, string>;
}
const send = async (handler: Handler, method: string, c: Call = {}) => {
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const headers: Record<string, string> = {
    ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
    ...(hasBody ? { 'content-type': c.type ?? 'application/json' } : {}),
    ...c.headers,
  };
  const res = await handler(
    new NextRequest(`http://localhost/api/x${c.query ? `?${c.query}` : ''}`, {
      method,
      headers,
      body: hasBody ? (c.raw ?? JSON.stringify(c.body ?? {})) : undefined,
    }),
    c.id ? { params: Promise.resolve({ id: c.id }) } : undefined,
  );
  return { status: res.status, headers: res.headers, json: (await res.json()) as Json };
};

beforeAll(async () => {
  await openTestDb();
  await initInventoryModels();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearInventoryData();
  setRateLimiter(new MemoryRateLimiter());
});

const projectBody = {
  name: 'Sky Heights',
  location: { city: 'Dhaka' },
  type: 'RESIDENTIAL',
};
const unitBody = { unitNo: 'A-101', floor: 1, sizeSqft: 1200, bedrooms: 3, price: 8_000_000 };

describe('authentication and the envelope', () => {
  const protectedCalls: Array<[string, Handler, string, Call]> = [
    ['GET /projects', projectsGET as Handler, 'GET', {}],
    ['POST /projects', projectsPOST as Handler, 'POST', { body: projectBody }],
    ['GET /projects/:id', projectGET as Handler, 'GET', { id: 'a'.repeat(24) }],
    ['GET /projects/:id/units', unitsGET as Handler, 'GET', { id: 'a'.repeat(24) }],
    ['POST /units/:id/hold', holdPOST as Handler, 'POST', { id: 'a'.repeat(24) }],
    ['GET /inventory/stats', statsGET as Handler, 'GET', {}],
    [
      'POST import',
      importPOST as Handler,
      'POST',
      { id: 'a'.repeat(24), type: 'text/csv', raw: 'x' },
    ],
  ];
  it.each(protectedCalls)(
    '%s without a token is 401 in the standard envelope',
    async (_n, h, m, c) => {
      const res = await send(h, m, c);
      expect(res.status).toBe(401);
      expect(res.json).toMatchObject({
        success: false,
        data: null,
        error: { code: ERROR_CODES.UNAUTHORIZED },
      });
    },
  );

  it('a malformed id is rejected with 422 before touching the database', async () => {
    const { token } = await tokenFor('ADMIN');
    const res = await send(projectGET as Handler, 'GET', { token, id: 'not-an-id' });
    expect(res.status).toBe(422);
    expect(res.json.error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });
});

describe('projects and blocks over HTTP', () => {
  it('ADMIN creates, reads, updates, lists and deletes a project; AGENT can only read', async () => {
    const admin = await tokenFor('ADMIN');
    const agent = await tokenFor('AGENT');

    const created = await send(projectsPOST as Handler, 'POST', {
      token: admin.token,
      body: projectBody,
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ success: true, error: null });
    const id = created.json.data.id as string;
    expect(created.json.data).toMatchObject({ name: 'Sky Heights', status: 'UPCOMING' });

    expect(
      (
        await send(projectsPOST as Handler, 'POST', {
          token: agent.token,
          body: { ...projectBody, name: 'Other' },
        })
      ).status,
    ).toBe(403);
    expect((await send(projectGET as Handler, 'GET', { token: agent.token, id })).status).toBe(200);
    expect(
      (
        await send(projectPATCH as Handler, 'PATCH', {
          token: agent.token,
          id,
          body: { status: 'ONGOING' },
        })
      ).status,
    ).toBe(403);

    const patched = await send(projectPATCH as Handler, 'PATCH', {
      token: admin.token,
      id,
      body: { status: 'ONGOING' },
    });
    expect(patched.json.data.status).toBe('ONGOING');
    const list = await send(projectsGET as Handler, 'GET', {
      token: agent.token,
      query: 'filter[status]=ONGOING',
    });
    expect(list.json.data).toMatchObject({ total: 1 });

    expect(
      (await send(projectDELETE as Handler, 'DELETE', { token: agent.token, id })).status,
    ).toBe(403);
    const del = await send(projectDELETE as Handler, 'DELETE', { token: admin.token, id });
    expect(del.status).toBe(200);
    expect(del.json).toMatchObject({ success: true, data: null });
    expect((await send(projectGET as Handler, 'GET', { token: admin.token, id })).status).toBe(404);
  });

  it('rejects an invalid project body with 422 and field details, and NoSQL operators with 400', async () => {
    const { token } = await tokenFor('ADMIN');
    const bad = await send(projectsPOST as Handler, 'POST', {
      token,
      body: { name: 'A', type: 'CASTLE', location: {} },
    });
    expect(bad.status).toBe(422);
    expect(bad.json.error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(JSON.stringify(bad.json.error?.details)).toContain('name');
    const inj = await send(projectsPOST as Handler, 'POST', {
      token,
      body: { ...projectBody, name: { $ne: 'x' } },
    });
    expect(inj.status).toBe(400);
    expect(inj.json.error?.code).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
  });

  it('blocks: create, list, rename, delete', async () => {
    const { token } = await tokenFor('MARKETING');
    const project = await makeProject();
    const pid = String(project._id);
    const created = await send(blocksPOST as Handler, 'POST', {
      token,
      id: pid,
      body: { name: 'Block A' },
    });
    expect(created.status).toBe(201);
    const bid = created.json.data.id as string;
    expect((await send(blocksGET as Handler, 'GET', { token, id: pid })).json.data).toHaveLength(1);
    expect(
      (await send(blockPATCH as Handler, 'PATCH', { token, id: bid, body: { name: 'Tower A' } }))
        .json.data.name,
    ).toBe('Tower A');
    expect((await send(blockDELETE as Handler, 'DELETE', { token, id: bid })).status).toBe(200);
    expect((await send(blocksGET as Handler, 'GET', { token, id: pid })).json.data).toHaveLength(0);
  });
});

describe('units over HTTP', () => {
  it('create -> hold -> second hold refused -> release -> status changes by role', async () => {
    const admin = await tokenFor('ADMIN');
    const agentA = await tokenFor('AGENT');
    const agentB = await tokenFor('AGENT');
    const project = await makeProject();
    const pid = String(project._id);

    const created = await send(unitsPOST as Handler, 'POST', {
      token: admin.token,
      id: pid,
      body: unitBody,
    });
    expect(created.status).toBe(201);
    const uid = created.json.data.id as string;
    expect(created.json.data).toMatchObject({ unitNo: 'A-101', status: 'AVAILABLE', holdBy: null });
    expect(
      (
        await send(unitsPOST as Handler, 'POST', {
          token: agentA.token,
          id: pid,
          body: { ...unitBody, unitNo: 'X' },
        })
      ).status,
    ).toBe(403);

    const held = await send(holdPOST as Handler, 'POST', {
      token: agentA.token,
      id: uid,
      body: { minutes: 45 },
    });
    expect(held.status).toBe(200);
    expect(held.json.data).toMatchObject({ status: 'HELD', holdBy: agentA.id });

    const second = await send(holdPOST as Handler, 'POST', { token: agentB.token, id: uid });
    expect(second.status).toBe(409);
    expect(second.json.error?.code).toBe(ERROR_CODES.UNIT_NOT_AVAILABLE);

    expect(
      (await send(releasePOST as Handler, 'POST', { token: agentB.token, id: uid })).status,
    ).toBe(403);
    expect(
      (
        await send(statusPOST as Handler, 'POST', {
          token: agentA.token,
          id: uid,
          body: { status: 'BOOKED' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await send(releasePOST as Handler, 'POST', { token: agentA.token, id: uid })).json.data
        .status,
    ).toBe('AVAILABLE');

    const booked = await send(statusPOST as Handler, 'POST', {
      token: admin.token,
      id: uid,
      body: { status: 'BOOKED', reason: 'walk-in' },
    });
    expect(booked.json.data.status).toBe('BOOKED');
    const bad = await send(statusPOST as Handler, 'POST', {
      token: admin.token,
      id: uid,
      body: { status: 'AVAILABLE' },
    });
    expect(bad.status).toBe(200); // BOOKED -> AVAILABLE is a legal cancellation
    const illegal = await send(statusPOST as Handler, 'POST', {
      token: admin.token,
      id: uid,
      body: { status: 'SOLD' },
    });
    expect(illegal.status).toBe(409);
    expect(illegal.json.error?.code).toBe(ERROR_CODES.INVALID_STATE_TRANSITION);
  });

  it('the status endpoint refuses HELD (422) and unknown values', async () => {
    const { token } = await tokenFor('ADMIN');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    for (const status of ['HELD', 'NOPE']) {
      const res = await send(statusPOST as Handler, 'POST', {
        token,
        id: String(unit._id),
        body: { status },
      });
      expect(res.status).toBe(422);
    }
  });

  it('an invalid hold duration is 422', async () => {
    const { token } = await tokenFor('AGENT');
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    for (const minutes of [0, -5, 1.5, 999_999, 'ten']) {
      const res = await send(holdPOST as Handler, 'POST', {
        token,
        id: String(unit._id),
        body: { minutes },
      });
      expect(res.status, String(minutes)).toBe(422);
    }
  });

  it('ACCEPTANCE: 8 simultaneous HTTP holds on one unit -> exactly one 200, seven 409', async () => {
    const project = await makeProject();
    const unit = await makeUnit(project._id);
    const agents = await Promise.all(Array.from({ length: 8 }, () => tokenFor('AGENT')));
    const results = await Promise.all(
      agents.map((a) =>
        send(holdPOST as Handler, 'POST', { token: a.token, id: String(unit._id) }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const losers = results.filter((r) => r.status !== 200);
    expect(losers).toHaveLength(7);
    expect(
      losers.every(
        (r) => r.status === 409 && r.json.error?.code === ERROR_CODES.UNIT_NOT_AVAILABLE,
      ),
    ).toBe(true);
    const winner = agents[results.findIndex((r) => r.status === 200)];
    expect((await UnitModel.findById(unit._id))?.holdBy?.toString()).toBe(winner?.id);
  });

  it('lists with filters and whitelists, reads and edits a unit, deletes an available one', async () => {
    const admin = await tokenFor('ADMIN');
    const viewer = await tokenFor('VIEWER');
    const project = await makeProject();
    const pid = String(project._id);
    const block = await makeBlock(project._id);
    const a = await makeUnit(project._id, { unitNo: 'A1', blockId: block._id });
    await makeUnit(project._id, { unitNo: 'A2', status: 'SOLD' });

    const list = await send(unitsGET as Handler, 'GET', {
      token: viewer.token,
      id: pid,
      query: 'filter[status]=AVAILABLE',
    });
    expect(list.json.data.items.map((u: { unitNo: string }) => u.unitNo)).toEqual(['A1']);
    expect(
      (
        await send(unitsGET as Handler, 'GET', {
          token: viewer.token,
          id: pid,
          query: 'filter[holdBy]=x',
        })
      ).status,
    ).toBe(422);
    expect(
      (await send(unitGET as Handler, 'GET', { token: viewer.token, id: String(a._id) })).json.data
        .unitNo,
    ).toBe('A1');
    expect(
      (
        await send(unitPATCH as Handler, 'PATCH', {
          token: viewer.token,
          id: String(a._id),
          body: { price: 1 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await send(unitPATCH as Handler, 'PATCH', {
          token: admin.token,
          id: String(a._id),
          body: { price: 123 },
        })
      ).json.data.price,
    ).toBe(123);
    // status cannot be smuggled in through PATCH: unknown keys are ignored by the schema
    const sneaky = await send(unitPATCH as Handler, 'PATCH', {
      token: admin.token,
      id: String(a._id),
      body: { price: 5, status: 'SOLD' },
    });
    expect(sneaky.json.data.status).toBe('AVAILABLE');
    expect(
      (await send(unitDELETE as Handler, 'DELETE', { token: admin.token, id: String(a._id) }))
        .status,
    ).toBe(200);
  });
});

describe('POST /projects/:id/units/import', () => {
  const upload = (token: string, id: string, c: Partial<Call> = {}) =>
    send(importPOST as Handler, 'POST', { token, id, type: 'text/csv', ...c });

  it('validates with ?dryRun=true, then imports; the report lists bad rows', async () => {
    const { token } = await tokenFor('ADMIN');
    const project = await makeProject();
    await makeBlock(project._id, 'Block A'); // the template refers to it
    const pid = String(project._id);
    const csv = `${UNIT_CSV_TEMPLATE.replace(/"/g, '')}\r\nBAD-1,,APARTMENT,x,900,2,S,100\r\n`;

    const dry = await upload(token, pid, { raw: csv, query: 'dryRun=true' });
    expect(dry.status).toBe(200);
    expect(dry.json.data).toMatchObject({
      dryRun: true,
      totalRows: 3,
      validRows: 2,
      invalidRows: 1,
      created: 0,
    });
    expect(await UnitModel.countDocuments({})).toBe(0);

    const real = await upload(token, pid, { raw: csv });
    expect(real.json.data).toMatchObject({ dryRun: false, created: 2, invalidRows: 1 });
    expect(real.json.data.errors).toEqual([
      { row: 4, column: 'floor', code: 'INVALID_NUMBER', value: 'x' },
    ]);
    expect(await UnitModel.countDocuments({})).toBe(2);
  });

  it('accepts text/plain and a charset suffix, rejects other content types', async () => {
    const { token } = await tokenFor('ADMIN');
    const pid = String((await makeProject())._id);
    const csv = 'unitNo,floor,sizeSqft,bedrooms,price\nA1,1,900,2,100';
    expect(
      (
        await upload(token, pid, {
          raw: csv,
          type: 'text/csv; charset=utf-8',
          query: 'dryRun=true',
        })
      ).status,
    ).toBe(200);
    expect(
      (await upload(token, pid, { raw: csv, type: 'text/plain', query: 'dryRun=true' })).status,
    ).toBe(200);
    for (const type of ['application/json', 'application/octet-stream', 'text/html']) {
      const res = await upload(token, pid, { raw: csv, type });
      expect(res.status, type).toBe(400);
    }
  });

  it('an empty body is a clear 422 (EMPTY_FILE), not a crash', async () => {
    const { token } = await tokenFor('ADMIN');
    const pid = String((await makeProject())._id);
    const res = await upload(token, pid, { raw: '' });
    expect(res.status).toBe(422);
    expect(res.json.error).toMatchObject({
      code: ERROR_CODES.IMPORT_FILE_INVALID,
      details: { reason: 'EMPTY_FILE' },
    });
  });

  it('a huge file is refused by the byte limit before it is parsed (declared and undeclared size)', async () => {
    process.env.IMPORT_MAX_BYTES = '2048';
    resetConfigCache();
    try {
      const { token } = await tokenFor('ADMIN');
      const pid = String((await makeProject())._id);
      const big = `unitNo,floor,sizeSqft,bedrooms,price\n${'A1,1,900,2,100\n'.repeat(500)}`;
      expect(big.length).toBeGreaterThan(2048);

      const declared = await upload(token, pid, {
        raw: big,
        headers: { 'content-length': String(big.length) },
      });
      expect(declared.status).toBe(400);
      expect(declared.json.error?.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);

      // No Content-Length (chunked): the stream itself is cut off at the limit.
      const bytes = new TextEncoder().encode(big);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 512) controller.enqueue(bytes.slice(i, i + 512));
          controller.close();
        },
      });
      const undeclared = await send(importPOST as Handler, 'POST', {
        token,
        id: pid,
        type: 'text/csv',
        raw: stream as unknown as BodyInit,
        headers: { 'content-length': '' },
      });
      expect(undeclared.status).toBe(400);
      expect(undeclared.json.error?.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
      expect(await UnitModel.countDocuments({})).toBe(0);
    } finally {
      delete process.env.IMPORT_MAX_BYTES;
      resetConfigCache();
    }
  });

  it('only ADMIN and MARKETING may import', async () => {
    const pid = String((await makeProject())._id);
    const csv = 'unitNo,floor,sizeSqft,bedrooms,price\nA1,1,900,2,100';
    for (const role of ['SALES_MANAGER', 'AGENT', 'PARTNER', 'VIEWER'] as const) {
      const { token } = await tokenFor(role);
      expect((await upload(token, pid, { raw: csv })).status, role).toBe(403);
    }
    expect((await upload((await tokenFor('MARKETING')).token, pid, { raw: csv })).status).toBe(200);
  });

  it('an unknown query parameter value is a 422', async () => {
    const { token } = await tokenFor('ADMIN');
    const pid = String((await makeProject())._id);
    expect((await upload(token, pid, { raw: 'x', query: 'dryRun=maybe' })).status).toBe(422);
  });
});

describe('GET /inventory/stats', () => {
  it('returns counts per project and type for any role with inventory:read', async () => {
    const { token } = await tokenFor('PARTNER');
    const project = await makeProject({ name: 'Alpha' });
    await makeUnit(project._id, { status: 'SOLD' });
    await makeUnit(project._id);
    const res = await send(statsGET as Handler, 'GET', { token });
    expect(res.status).toBe(200);
    expect(res.json.data.projects[0]).toMatchObject({
      name: 'Alpha',
      total: 2,
      soldOutPercent: 50,
      counts: { AVAILABLE: 1, SOLD: 1, HELD: 0, BOOKED: 0 },
    });
    expect(
      (await send(statsGET as Handler, 'GET', { token, query: `projectId=${String(project._id)}` }))
        .json.data.totals.total,
    ).toBe(2);
    expect(
      (await send(statsGET as Handler, 'GET', { token, query: 'projectId=nope' })).status,
    ).toBe(422);
  });
});
