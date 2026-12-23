import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { MemoryEmailProvider, setEmailProvider } from '../../../email/provider';
import { MemoryRateLimiter, setRateLimiter } from '../../../lib/rate-limit';
import { signAccessToken } from '../../../lib/auth/tokens';
import { UserModel } from '../../../models/user.model';
import { clearAuthData, initModels, makeUser } from '../../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../../test/db';
import { POST as deactivatePOST } from './[id]/deactivate/route';
import { GET as getGET, PATCH as patchPATCH } from './[id]/route';
import { POST as reactivatePOST } from './[id]/reactivate/route';
import { PUT as rolesPUT } from './[id]/roles/route';
import { PUT as teamPUT } from './[id]/team/route';
import { POST as invitePOST } from './invite/route';
import { GET as listGET, POST as createPOST } from './route';

const mail = new MemoryEmailProvider();
beforeAll(async () => {
  await openTestDb();
  await initModels();
  setEmailProvider(mail);
});
afterAll(async () => {
  setEmailProvider(undefined);
  await closeTestDb();
});
beforeEach(async () => {
  await clearAuthData();
  mail.sent.length = 0;
  setRateLimiter(new MemoryRateLimiter());
});

const tokenFor = async (u: { _id: unknown }) =>
  (await signAccessToken({ userId: String(u._id), sessionId: 's' })).token;

type Routed = (req: NextRequest, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
const hit = (handler: Routed, method: string, token: string | undefined, body?: unknown, id = '') =>
  handler(
    new NextRequest(`http://localhost/api/users/${id}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    }),
    { params: Promise.resolve({ id }) },
  );

const valid = {
  create: {
    name: 'N',
    email: 'n@example.com',
    roles: ['AGENT'],
    password: 'a perfectly fine passphrase',
  },
  invite: { name: 'I', email: 'i@example.com', roles: ['AGENT'] },
};

describe('authentication on every users endpoint', () => {
  it('returns 401 without a token', async () => {
    const id = '64b000000000000000000001';
    const calls = [
      hit(listGET, 'GET', undefined),
      hit(createPOST, 'POST', undefined, valid.create),
      hit(invitePOST, 'POST', undefined, valid.invite),
      hit(getGET, 'GET', undefined, undefined, id),
      hit(patchPATCH, 'PATCH', undefined, { name: 'x' }, id),
      hit(deactivatePOST, 'POST', undefined, {}, id),
      hit(reactivatePOST, 'POST', undefined, {}, id),
      hit(rolesPUT, 'PUT', undefined, { roles: ['ADMIN'] }, id),
      hit(teamPUT, 'PUT', undefined, { teamId: null }, id),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(401);
  });
});

describe('RBAC matrix over HTTP: every role x every admin endpoint', () => {
  const target = '64b000000000000000000002';
  type Endpoint = {
    name: string;
    run: (token: string, id: string) => Promise<Response>;
    adminOnly: boolean;
  };
  const endpoints: Endpoint[] = [
    { name: 'GET /users', adminOnly: false, run: (t) => hit(listGET, 'GET', t) },
    { name: 'POST /users', adminOnly: true, run: (t) => hit(createPOST, 'POST', t, valid.create) },
    {
      name: 'POST /users/invite',
      adminOnly: true,
      run: (t) => hit(invitePOST, 'POST', t, valid.invite),
    },
    {
      name: 'GET /users/:id',
      adminOnly: false,
      run: (t, id) => hit(getGET, 'GET', t, undefined, id),
    },
    {
      name: 'PATCH /users/:id',
      adminOnly: true,
      run: (t, id) => hit(patchPATCH, 'PATCH', t, { name: 'x' }, id),
    },
    {
      name: 'POST deactivate',
      adminOnly: true,
      run: (t, id) => hit(deactivatePOST, 'POST', t, {}, id),
    },
    {
      name: 'POST reactivate',
      adminOnly: true,
      run: (t, id) => hit(reactivatePOST, 'POST', t, {}, id),
    },
    {
      name: 'PUT roles',
      adminOnly: true,
      run: (t, id) => hit(rolesPUT, 'PUT', t, { roles: ['VIEWER'] }, id),
    },
    {
      name: 'PUT team',
      adminOnly: true,
      run: (t, id) => hit(teamPUT, 'PUT', t, { teamId: null }, id),
    },
  ];
  const cases = ROLES.flatMap((role) => endpoints.map((e) => ({ role, e })));

  it.each(cases)('$role -> $e.name', async ({ role, e }) => {
    const actor = await makeUser({ roles: [role as Role], email: `actor-${role}@example.com` });
    const victim = await makeUser({ email: 'victim@example.com', roles: ['AGENT'] });
    const id =
      e.name.includes(':id') || /deactivate|reactivate|roles|team/.test(e.name)
        ? String(victim._id)
        : target;
    const res = await e.run(await tokenFor(actor), id);
    const allowed =
      role === 'ADMIN' ||
      (!e.adminOnly && role === 'SALES_MANAGER' && e.name.startsWith('GET /users'));
    if (allowed)
      expect([200, 201, 404]).toContain(res.status); // 404: manager reading outside own team
    else expect(res.status).toBe(403);
    if (!allowed) {
      const fresh = await UserModel.findById(victim._id);
      expect(fresh?.roles).toEqual(['AGENT']); // nothing was modified
      expect(fresh?.status).toBe('active');
    }
  });
});

describe('admin flows over HTTP', () => {
  const adminToken = async () =>
    tokenFor(await makeUser({ roles: ['ADMIN'], email: 'root@example.com' }));

  it('create (201) -> list -> get -> patch -> roles -> team -> deactivate -> reactivate', async () => {
    const t = await adminToken();
    const created = await hit(createPOST, 'POST', t, valid.create);
    expect(created.status).toBe(201);
    const user = (await created.json()).data;
    expect(JSON.stringify(user)).not.toMatch(/passwordHash|passphrase/);

    const list = await (await hit(listGET, 'GET', t)).json();
    expect(list.data.total).toBe(2);
    expect((await (await hit(getGET, 'GET', t, undefined, user.id)).json()).data.email).toBe(
      'n@example.com',
    );
    expect((await hit(patchPATCH, 'PATCH', t, { name: 'Renamed' }, user.id)).status).toBe(200);
    const roles = await (
      await hit(rolesPUT, 'PUT', t, { roles: ['SALES_MANAGER'] }, user.id)
    ).json();
    expect(roles.data.roles).toEqual(['SALES_MANAGER']);
    const team = '64b0000000000000000000aa';
    expect(
      (await (await hit(teamPUT, 'PUT', t, { teamId: team }, user.id)).json()).data.teamId,
    ).toBe(team);
    expect((await (await hit(deactivatePOST, 'POST', t, {}, user.id)).json()).data.status).toBe(
      'inactive',
    );
    expect((await (await hit(reactivatePOST, 'POST', t, {}, user.id)).json()).data.status).toBe(
      'active',
    );
  });

  it('invite returns 201 and emails the link; duplicate email is 409', async () => {
    const t = await adminToken();
    expect((await hit(invitePOST, 'POST', t, valid.invite)).status).toBe(201);
    expect(mail.sent).toHaveLength(1);
    const dup = await hit(invitePOST, 'POST', t, valid.invite);
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe('DUPLICATE_KEY');
    expect(mail.sent).toHaveLength(1);
  });

  it('validates input: 422 for bad bodies/ids/roles/phones/weak passwords, 400 for operator injection', async () => {
    const t = await adminToken();
    const bads: Array<[Promise<Response>, number]> = [
      [hit(createPOST, 'POST', t, { ...valid.create, password: 'short' }), 422],
      [hit(createPOST, 'POST', t, { ...valid.create, roles: ['GOD'] }), 422],
      [hit(createPOST, 'POST', t, { ...valid.create, phone: '01712345678' }), 422],
      [hit(createPOST, 'POST', t, { ...valid.create, email: 'not-an-email' }), 422],
      [hit(getGET, 'GET', t, undefined, 'not-an-id'), 422],
      [hit(rolesPUT, 'PUT', t, { roles: [] }, '64b000000000000000000001'), 422],
      [hit(patchPATCH, 'PATCH', t, {}, '64b000000000000000000001'), 422],
      [hit(createPOST, 'POST', t, { ...valid.create, email: { $ne: '' } }), 400],
      [hit(listGET, 'GET', t, undefined), 200],
    ];
    for (const [p, status] of bads) expect((await p).status).toBe(status);
  });

  it('rejects unknown query params and non-whitelisted sort/filter on the list', async () => {
    const t = await adminToken();
    const q = (qs: string) =>
      listGET(
        new NextRequest(`http://localhost/api/users?${qs}`, {
          headers: { authorization: `Bearer ${t}` },
        }),
      );
    for (const qs of [
      'sort=passwordHash',
      'filter[passwordHash]=x',
      'filter[email][$ne]=x',
      'foo=bar',
    ])
      expect([400, 422]).toContain((await q(qs)).status);
    expect((await q('sort=-createdAt&pageSize=5&filter[status]=active')).status).toBe(200);
  });

  it('a deactivated admin token stops working at once', async () => {
    const other = await makeUser({ roles: ['ADMIN'], email: 'other-admin@example.com' });
    const t = await adminToken();
    const otherToken = await tokenFor(other);
    expect((await hit(listGET, 'GET', otherToken)).status).toBe(200);
    expect((await hit(deactivatePOST, 'POST', t, {}, String(other._id))).status).toBe(200);
    expect((await hit(listGET, 'GET', otherToken)).status).toBe(401);
  });

  it('the last-admin and self-deactivation guards return 409 / 403', async () => {
    const solo = await makeUser({ roles: ['ADMIN'], email: 'solo@example.com' });
    const t = await tokenFor(solo);
    expect((await hit(deactivatePOST, 'POST', t, {}, String(solo._id))).status).toBe(403);
    expect((await hit(rolesPUT, 'PUT', t, { roles: ['AGENT'] }, String(solo._id))).status).toBe(
      403,
    );
  });
});
