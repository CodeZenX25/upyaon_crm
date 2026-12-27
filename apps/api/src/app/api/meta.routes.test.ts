import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@re-crm/shared';
import { signAccessToken } from '../../lib/auth/tokens';
import { decryptSecret, encryptSecret } from '../../lib/secret-box';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { MetaFormModel } from '../../models/meta-form.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { WebhookEventModel } from '../../models/webhook-event.model';
import { makeUser } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import {
  APP_ID,
  FORM_ID,
  FakeGraph,
  META_ENV,
  PAGE_ID,
  PAGE_TOKEN,
  notification,
  setMetaEnv,
  sign,
} from '../../test/fake-graph';
import { clearLeadData, initLeadModels } from '../../test/lead-helpers';
import { DELETE as disconnect } from './integrations/meta/connections/[id]/route';
import { POST as reconcile } from './integrations/meta/connections/[id]/reconcile/route';
import { POST as connect } from './integrations/meta/connections/route';
import { POST as retryOne } from './integrations/meta/failed-jobs/[id]/retry/route';
import { POST as retryAll } from './integrations/meta/failed-jobs/retry/route';
import { GET as failedJobs } from './integrations/meta/failed-jobs/route';
import { PUT as putForm } from './integrations/meta/forms/[id]/route';
import { GET as getForms } from './integrations/meta/forms/route';
import { GET as health } from './integrations/meta/route';
import { GET as verify, POST as hook } from './webhooks/meta/route';

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
interface Json {
  success: boolean;
  data: Record<string, unknown> & { id: string; items: unknown[] };
  error: { code: string } | null;
}
const tokenFor = async (role: Role) =>
  (
    await signAccessToken({
      userId: String((await makeUser({ roles: [role] }))._id),
      sessionId: 's',
    })
  ).token;
const send = async (
  handler: unknown,
  method: string,
  o: { token?: string; id?: string; body?: unknown } = {},
) => {
  const res = await (handler as Handler)(
    new NextRequest('http://localhost/api/x', {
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
const deliver = (raw: string, signature: string | null, type = 'application/json') =>
  hook(
    new NextRequest('http://localhost/api/webhooks/meta', {
      method: 'POST',
      headers: {
        'content-type': type,
        ...(signature ? { 'x-hub-signature-256': signature } : {}),
      },
      body: raw,
    }),
    {},
  );

beforeAll(async () => {
  setMetaEnv();
  await openTestDb();
  await initLeadModels();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  setMetaEnv(false);
  await closeTestDb();
});
beforeEach(async () => {
  await clearLeadData();
  setRateLimiter(new MemoryRateLimiter());
  vi.stubGlobal('fetch', new FakeGraph().fetch);
});

describe('webhook verification (GET)', () => {
  const get = (q: Record<string, string>) =>
    verify(new NextRequest(`http://localhost/api/webhooks/meta?${new URLSearchParams(q)}`));
  const good = {
    'hub.mode': 'subscribe',
    'hub.verify_token': META_ENV.META_WEBHOOK_VERIFY_TOKEN,
    'hub.challenge': '1158201444',
  };

  it('echoes the bare challenge only for the right token', async () => {
    const res = await get(good);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('1158201444');
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect((await get({ ...good, 'hub.verify_token': 'wrong' })).status).toBe(403);
    expect((await get({ ...good, 'hub.mode': 'other' })).status).toBe(403);
    expect((await get({ ...good, 'hub.challenge': '<script>' })).status).toBe(403);
    expect((await get({})).status).toBe(403);
  });
});

describe('webhook receiver (POST)', () => {
  it('accepts a correctly signed event once, and answers without calling Meta', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const raw = notification('901');
    for (let i = 0; i < 2; i++) expect((await deliver(raw, sign(raw))).status).toBe(200);
    expect(await WebhookEventModel.countDocuments({})).toBe(1);
    expect(await OutboxEventModel.countDocuments({})).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('checks the signature over the exact bytes', async () => {
    const raw = notification('901');
    const bad: Array<[string, string | null]> = [
      [raw, null],
      [raw, 'sha256='],
      [raw, sign(raw, 'another-secret-000000')],
      [raw, sign(raw).replace('sha256=', 'sha1=')],
      [`${raw} `, sign(raw)],
      [raw.replace('901', '902'), sign(raw)],
    ];
    for (const [body, signature] of bad) {
      const res = await deliver(body, signature);
      expect(res.status).toBe(401);
      expect(((await res.json()) as Json).error?.code).toBe('SIGNATURE_INVALID');
    }
    expect(await WebhookEventModel.countDocuments({})).toBe(0);
    // Unicode is signed as sent.
    const bangla = notification('903').replace('"time":1', '"note":"\u09a8\u09be\u09ae","time":1');
    expect((await deliver(bangla, sign(bangla))).status).toBe(200);
  });

  it('handles broken and unrelated bodies, and a missing configuration', async () => {
    expect((await deliver('{oops', sign('{oops'))).status).toBe(400);
    const other = '{"object":"page","entry":[{"changes":[{"field":"feed","value":{}}]}]}';
    expect((await deliver(other, sign(other))).status).toBe(200);
    expect((await deliver(other, sign(other), 'text/plain')).status).toBe(400);
    setMetaEnv(false);
    try {
      expect((await deliver(other, sign(other))).status).toBe(503);
    } finally {
      setMetaEnv();
    }
  });
});

describe('integration API', () => {
  it('needs a signed-in user with the right role', async () => {
    const agent = await tokenFor('AGENT');
    const id = '64b000000000000000000001';
    const all: Array<[unknown, string, unknown?]> = [
      [health, 'GET'],
      [connect, 'POST', { pageId: PAGE_ID, appId: APP_ID, accessToken: PAGE_TOKEN }],
      [disconnect, 'DELETE'],
      [reconcile, 'POST'],
      [failedJobs, 'GET'],
      [retryAll, 'POST'],
      [retryOne, 'POST'],
      [getForms, 'GET'],
      [
        putForm,
        'PUT',
        { mapping: { phone: 'p' }, consentMarketing: false, consentWhatsapp: false },
      ],
    ];
    for (const [h, method, body] of all) {
      expect((await send(h, method, { id, body })).status).toBe(401);
      expect((await send(h, method, { id, body, token: agent })).status).toBe(403);
    }
  });

  it('connects, reports health, retries, maps and disconnects', async () => {
    const token = await tokenFor('ADMIN');
    const bad = await send(connect, 'POST', { token, body: { pageId: 'x', appId: APP_ID } });
    expect(bad.status).toBe(422);
    const made = await send(connect, 'POST', {
      token,
      body: { pageId: PAGE_ID, appId: APP_ID, accessToken: PAGE_TOKEN },
    });
    expect(made.status).toBe(200);
    expect(JSON.stringify(made.json)).not.toContain(PAGE_TOKEN);
    const id = made.json.data.id;
    expect((await send(health, 'GET', { token })).json.data).toMatchObject({
      missingConfig: [],
      connections: [{ id }],
      lastEvent: null,
    });
    expect((await send(reconcile, 'POST', { token, id })).status).toBe(200);
    expect((await send(failedJobs, 'GET', { token })).json.data.items).toEqual([]);
    expect((await send(retryAll, 'POST', { token })).json.data).toEqual({ retried: 0 });
    expect((await send(retryOne, 'POST', { token, id })).status).toBe(404);

    const form = await MetaFormModel.create({
      formId: FORM_ID,
      pageId: PAGE_ID,
      questions: [{ key: 'tel', label: null }],
    });
    const rules = { mapping: { phone: 'tel' }, consentMarketing: true, consentWhatsapp: false };
    const saved = await send(putForm, 'PUT', { token, id: String(form._id), body: rules });
    expect(saved.json.data).toMatchObject({ ...rules, reviewed: true });
    const twice = { ...rules, mapping: { phone: 'tel', name: 'tel' } };
    expect((await send(putForm, 'PUT', { token, id: String(form._id), body: twice })).status).toBe(
      422,
    );
    expect((await send(getForms, 'GET', { token })).json.data.items).toHaveLength(1);
    expect((await send(disconnect, 'DELETE', { token, id })).status).toBe(200);
  });
});

describe('secret box', () => {
  it('round-trips, never repeats itself, and detects a wrong context or a changed value', () => {
    const a = encryptSecret('s3cret', 'page:1');
    expect(decryptSecret(a, 'page:1')).toBe('s3cret');
    expect(encryptSecret('s3cret', 'page:1')).not.toBe(a);
    expect(() => decryptSecret(a, 'page:2')).toThrow();
    expect(() => decryptSecret(`${a.slice(0, -2)}AA`, 'page:1')).toThrow();
    expect(() => decryptSecret('plain', 'page:1')).toThrow('unknown secret format');
  });
});
