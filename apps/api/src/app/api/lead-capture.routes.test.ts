import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import type { Role } from '@re-crm/shared';
import { resetConfigCache } from '../../config';
import { signAccessToken } from '../../lib/auth/tokens';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { LeadModel } from '../../models/lead.model';
import { makeUser } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import { clearLeadData, initLeadModels, nextPhone } from '../../test/lead-helpers';
import { GET as formGET, PATCH as formPATCH, DELETE as formDELETE } from './lead-forms/[id]/route';
import { GET as snippetsGET } from './lead-forms/[id]/snippets/route';
import { GET as formsGET, POST as formsPOST } from './lead-forms/route';
import { POST as matchPOST } from './lead-import-templates/match/route';
import { GET as importGET } from './lead-imports/[id]/route';
import { GET as importsGET, POST as importsPOST } from './lead-imports/route';
import { GET as leadsGET, POST as leadsPOST } from './leads/route';

interface Json {
  success: boolean;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  error: { code: string; message: string; details?: any } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
}
type Handler = (req: NextRequest, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;

const tokenFor = async (role: Role) => {
  const user = await makeUser({ roles: [role] });
  return (await signAccessToken({ userId: String(user._id), sessionId: 's' })).token;
};

interface Call {
  token?: string;
  id?: string;
  query?: string;
  body?: unknown;
  raw?: string;
  type?: string;
}
const send = async (handler: Handler, method: string, c: Call = {}) => {
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const res = await handler(
    new NextRequest(`http://localhost/api/x${c.query ? `?${c.query}` : ''}`, {
      method,
      headers: {
        ...(c.token ? { authorization: `Bearer ${c.token}` } : {}),
        ...(hasBody ? { 'content-type': c.type ?? 'application/json' } : {}),
      },
      body: hasBody ? (c.raw ?? JSON.stringify(c.body ?? {})) : undefined,
    }),
    c.id ? { params: Promise.resolve({ id: c.id }) } : undefined,
  );
  return { status: res.status, json: (await res.json()) as Json };
};

const formBody = (over: Record<string, unknown> = {}) => ({
  name: 'Landing page',
  consentText: 'I agree to be contacted about this project.',
  allowedOrigins: ['https://www.example.com'],
  ...over,
});

beforeAll(async () => {
  process.env.IMPORT_MAX_BYTES = '4096';
  resetConfigCache();
  await openTestDb();
  await initLeadModels();
});
afterAll(async () => {
  delete process.env.IMPORT_MAX_BYTES;
  resetConfigCache();
  await closeTestDb();
});
beforeEach(async () => {
  await clearLeadData();
  setRateLimiter(new MemoryRateLimiter());
});

describe('import template match API', () => {
  const call = async (role: Role | null, headers: unknown) =>
    send(matchPOST, 'POST', {
      token: role ? await tokenFor(role) : undefined,
      body: { headers },
    });

  it('needs a signed-in user with lead:import', async () => {
    expect((await call(null, ['name'])).status).toBe(401);
    expect((await call('AGENT', ['name'])).status).toBe(403);
  });

  it('validates the body and returns null when nothing was saved', async () => {
    expect((await call('ADMIN', 'name')).status).toBe(422);
    expect((await call('ADMIN', [{ $ne: null }])).status).toBe(400);
    const res = await call('ADMIN', ['name', 'phone']);
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ template: null });
  });
});

describe('lead form admin API', () => {
  it('requires authentication', async () => {
    for (const [h, m] of [
      [formsGET, 'GET'],
      [formsPOST, 'POST'],
    ] as const) {
      const r = await send(h as Handler, m);
      expect(r.status).toBe(401);
      expect(r.json.error?.code).toBe(ERROR_CODES.UNAUTHORIZED);
    }
  });

  it('create, read, list, update, snippets and delete over HTTP', async () => {
    const token = await tokenFor('ADMIN');
    const created = await send(formsPOST as Handler, 'POST', { token, body: formBody() });
    expect(created.status).toBe(201);
    const id = created.json.data.id as string;
    expect(created.json.data.formKey).toMatch(/^lf_/);

    expect((await send(formGET as Handler, 'GET', { token, id })).json.data.name).toBe(
      'Landing page',
    );
    expect((await send(formsGET as Handler, 'GET', { token })).json.data.total).toBe(1);
    const patched = await send(formPATCH as Handler, 'PATCH', {
      token,
      id,
      body: { status: 'paused' },
    });
    expect(patched.json.data.status).toBe('paused');
    const snippets = await send(snippetsGET as Handler, 'GET', { token, id });
    expect(snippets.json.data.html).toContain('<form');
    expect(snippets.json.data.embed).toContain('<script');
    expect((await send(formDELETE as Handler, 'DELETE', { token, id })).status).toBe(200);
    expect((await send(formGET as Handler, 'GET', { token, id })).status).toBe(404);
  });

  it('a partial update changes only what was sent (pausing must not reset the settings)', async () => {
    const token = await tokenFor('ADMIN');
    const agent = await makeUser({ roles: ['AGENT'] });
    const settings = {
      fields: [
        { key: 'name', label: 'Your name', required: true },
        { key: 'phone', label: 'Mobile', required: true },
        { key: 'email', label: 'Email', required: false },
      ],
      consentWhatsapp: true,
      thankYouMessage: 'Dhonnobad',
      thankYouUrl: 'https://www.example.com/thanks',
      assignment: { strategy: 'round_robin', agentIds: [String(agent._id)] },
      captchaRequired: true,
    };
    const created = await send(formsPOST as Handler, 'POST', { token, body: formBody(settings) });
    const id = created.json.data.id as string;

    const patched = await send(formPATCH as Handler, 'PATCH', {
      token,
      id,
      body: { status: 'paused' },
    });
    expect(patched.status).toBe(200);
    expect(patched.json.data).toMatchObject({ ...settings, status: 'paused' });

    const empty = await send(formPATCH as Handler, 'PATCH', { token, id, body: {} });
    expect(empty.status).toBe(422);
  });

  it('validates the body and operator injection', async () => {
    const token = await tokenFor('ADMIN');
    const bad = await send(formsPOST as Handler, 'POST', {
      token,
      body: formBody({
        allowedOrigins: ['*'],
        consentText: 'x',
        thankYouUrl: 'javascript:alert(1)',
      }),
    });
    expect(bad.status).toBe(422);
    expect(bad.json.error?.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    const op = await send(formsPOST as Handler, 'POST', {
      token,
      body: formBody({ name: { $ne: 'x' } }),
    });
    expect(op.status).toBe(400);
    expect(op.json.error?.code).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
    const unknownId = await send(formGET as Handler, 'GET', { token, id: 'not-an-id' });
    expect(unknownId.status).toBe(422);
  });

  it('forbids roles without campaign:manage from writing', async () => {
    for (const role of ['AGENT', 'PARTNER'] as const) {
      const token = await tokenFor(role);
      expect((await send(formsPOST as Handler, 'POST', { token, body: formBody() })).status).toBe(
        403,
      );
      expect((await send(formsGET as Handler, 'GET', { token })).status).toBe(403);
    }
    const viewer = await tokenFor('VIEWER');
    expect((await send(formsGET as Handler, 'GET', { token: viewer })).status).toBe(200);
    expect(
      (await send(formsPOST as Handler, 'POST', { token: viewer, body: formBody() })).status,
    ).toBe(403);
  });
});

describe('lead import API', () => {
  const csv = (rows: string[][]) => ['Name,Phone', ...rows.map((r) => r.join(','))].join('\r\n');
  const body = (text: string, over: Record<string, unknown> = {}) => ({
    csv: text,
    mapping: { name: 'Name', phone: 'Phone' },
    ...over,
  });

  it('dry run answers 200, a real import 201, and the batch can be read back', async () => {
    const token = await tokenFor('SALES_MANAGER');
    const text = csv([
      ['A B', nextPhone()],
      ['C D', nextPhone()],
      ['', '12'],
    ]);
    const dry = await send(importsPOST as Handler, 'POST', {
      token,
      body: body(text, { dryRun: true }),
    });
    expect(dry.status).toBe(200);
    expect(dry.json.data).toMatchObject({ created: 2, invalid: 1, dryRun: true });
    const real = await send(importsPOST as Handler, 'POST', { token, body: body(text) });
    expect(real.status).toBe(201);
    expect(real.json.data).toMatchObject({ created: 2, invalid: 1, status: 'completed' });
    expect(await LeadModel.countDocuments({})).toBe(2);
    const one = await send(importGET as Handler, 'GET', { token, id: real.json.data.batchId });
    expect(one.json.data.errors).toHaveLength(2);
    expect((await send(importsGET as Handler, 'GET', { token })).json.data.total).toBe(1);
  });

  it('rejects the wrong content type, bad JSON, oversize bodies and operators', async () => {
    const token = await tokenFor('ADMIN');
    const type = await send(importsPOST as Handler, 'POST', { token, raw: 'x', type: 'text/csv' });
    expect(type.status).toBe(400);
    const bad = await send(importsPOST as Handler, 'POST', { token, raw: '{nope' });
    expect(bad.json.error?.code).toBe(ERROR_CODES.INVALID_JSON);
    const big = await send(importsPOST as Handler, 'POST', {
      token,
      body: body(csv(Array.from({ length: 4000 }, (_, i) => [`N${i}`, '01712845679']))),
    });
    expect(big.json.error?.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
    const op = await send(importsPOST as Handler, 'POST', {
      token,
      body: { csv: 'x', mapping: { name: 'Name', phone: { $ne: 1 } } },
    });
    expect(op.json.error?.code).toBe(ERROR_CODES.NOSQL_OPERATOR_REJECTED);
    const noMapping = await send(importsPOST as Handler, 'POST', {
      token,
      body: { csv: 'Name,Phone\r\nA,1', mapping: { name: 'Name' } },
    });
    expect(noMapping.status).toBe(422);
    const noFile = await send(importsPOST as Handler, 'POST', {
      token,
      body: body('Name,Mobile\r\nA,1'),
    });
    expect(noFile.json.error?.code).toBe(ERROR_CODES.IMPORT_FILE_INVALID);
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('is forbidden for agents, partners, viewers and marketing', async () => {
    for (const role of ['AGENT', 'PARTNER', 'VIEWER', 'MARKETING'] as const) {
      const token = await tokenFor(role);
      expect(
        (
          await send(importsPOST as Handler, 'POST', {
            token,
            body: body(csv([['A', nextPhone()]])),
          })
        ).status,
      ).toBe(403);
    }
    expect((await send(importsPOST as Handler, 'POST', { body: body('x') })).status).toBe(401);
  });
});

describe('manual lead entry: walk-in, referral, call', () => {
  const create = (token: string, over: Record<string, unknown>) =>
    send(leadsPOST as Handler, 'POST', {
      token,
      body: { name: 'Karim Hossain', phones: [nextPhone()], ...over },
    });

  it.each(['walk_in', 'call', 'manual', 'partner'])('accepts source %s', async (source) => {
    const token = await tokenFor('SALES_MANAGER');
    const r = await create(token, { source });
    expect(r.status).toBe(201);
    expect(r.json.data.lead.source).toBe(source);
  });

  it('a referral needs to say who referred the lead', async () => {
    const token = await tokenFor('SALES_MANAGER');
    const missing = await create(token, { source: 'referral' });
    expect(missing.status).toBe(422);
    expect(JSON.stringify(missing.json.error?.details)).toContain('sourceDetail');
    const ok = await create(token, { source: 'referral', sourceDetail: 'Referred by Mr. Salam' });
    expect(ok.status).toBe(201);
    expect(ok.json.data.lead).toMatchObject({
      source: 'referral',
      sourceDetail: 'Referred by Mr. Salam',
    });
  });

  it('keeps XSS in text fields as text and rejects an unknown source', async () => {
    const token = await tokenFor('SALES_MANAGER');
    const xss = `"><script>alert(1)</script>`;
    const r = await create(token, {
      name: xss,
      source: 'walk_in',
      sourceDetail: xss,
      locationPreference: xss,
    });
    expect(r.status).toBe(201);
    expect(r.json.data.lead).toMatchObject({
      name: xss,
      sourceDetail: xss,
      locationPreference: xss,
    });
    expect((await create(token, { source: 'carrier_pigeon' })).status).toBe(422);
  });

  it('an agent can enter a walk-in and owns it; the list can filter by the new sources', async () => {
    const agent = await tokenFor('AGENT');
    const r = await create(agent, { source: 'walk_in' });
    expect(r.status).toBe(201);
    const list = await send(leadsGET as Handler, 'GET', {
      token: agent,
      query: 'filter[source]=walk_in,call',
    });
    expect(list.json.data.total).toBe(1);
  });
});
