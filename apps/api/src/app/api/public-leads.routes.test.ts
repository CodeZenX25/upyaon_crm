import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, LeadFormBodySchema } from '@re-crm/shared';
import type { LeadFormInput } from '@re-crm/shared';
import { resetConfigCache } from '../../config';
import { setCaptchaVerifier } from '../../lib/captcha';
import { MemoryRateLimiter, setRateLimiter } from '../../lib/rate-limit';
import { LeadActivityModel } from '../../models/lead-activity.model';
import { LeadAttributionModel } from '../../models/lead-attribution.model';
import { LeadFormSubmissionModel } from '../../models/lead-form-submission.model';
import { LeadFormModel } from '../../models/lead-form.model';
import { LeadModel } from '../../models/lead.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { auditActions, meta } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import { clearLeadData, initLeadModels, makeActor, nextPhone } from '../../test/lead-helpers';
import { createLeadForm, deleteLeadForm } from '../../services/lead-form.service';
import { GET as configGET, OPTIONS as configOPTIONS } from './public/forms/[formKey]/route';
import { GET as embedGET } from './public/forms/embed.js/route';
import { OPTIONS as leadOPTIONS, POST as leadPOST } from './public/leads/[formKey]/route';

const ORIGIN = 'https://www.example.com';
const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;

interface Json {
  success: boolean;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  error: { code: string; message: string; details?: any } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
}

let ipCounter = 0;
const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
let sidCounter = 0;
const sid = () => `sub_${String(++sidCounter).padStart(8, '0')}_abcdefgh`;

interface Send {
  origin?: string | null;
  referer?: string;
  ip?: string;
  type?: string;
  accept?: string;
  raw?: string;
  headers?: Record<string, string>;
}
const post = (formKey: string, body: unknown, o: Send = {}) => {
  const type = o.type ?? 'application/json';
  const raw = o.raw ?? (type === 'application/json' ? JSON.stringify(body) : String(body));
  const headers: Record<string, string> = {
    'content-type': type,
    'x-forwarded-for': o.ip ?? freshIp(),
    ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }),
    ...(o.referer ? { referer: o.referer } : {}),
    ...(o.accept ? { accept: o.accept } : {}),
    ...o.headers,
  };
  return leadPOST(
    new NextRequest(`http://localhost/api/public/leads/${formKey}`, {
      method: 'POST',
      headers,
      body: raw,
    }),
    { params: Promise.resolve({ formKey }) },
  );
};
const submit = async (formKey: string, body: unknown, o: Send = {}) => {
  const res = await post(formKey, body, o);
  return { status: res.status, headers: res.headers, json: (await res.json()) as Json };
};

const valid = (over: Record<string, unknown> = {}) => ({
  name: 'Rahim Uddin',
  phone: nextPhone(),
  consent: true,
  submissionId: sid(),
  ...over,
});

let admin: Awaited<ReturnType<typeof makeActor>>;
const mkForm = async (over: Partial<LeadFormInput> = {}) =>
  createLeadForm(
    admin.actor,
    LeadFormBodySchema.parse({
      name: 'Landing page',
      consentText: 'I agree to be contacted about this project.',
      allowedOrigins: [ORIGIN],
      fields: [
        { key: 'name', label: 'Name', required: true },
        { key: 'phone', label: 'Phone', required: true },
        { key: 'email', label: 'Email', required: false },
        { key: 'message', label: 'Message', required: false },
      ],
      ...over,
    }),
    meta,
  );

beforeAll(async () => {
  process.env.TRUST_PROXY = 'true';
  process.env.PUBLIC_FORM_RATE_LIMIT_LIMIT = '5';
  process.env.RATE_LIMIT_LIMIT = '100000';
  resetConfigCache();
  await openTestDb();
  await initLeadModels();
});
afterAll(async () => {
  delete process.env.TRUST_PROXY;
  delete process.env.PUBLIC_FORM_RATE_LIMIT_LIMIT;
  delete process.env.RATE_LIMIT_LIMIT;
  resetConfigCache();
  await closeTestDb();
});
beforeEach(async () => {
  await clearLeadData();
  setRateLimiter(new MemoryRateLimiter());
  admin = await makeActor(['ADMIN']);
});
afterEach(() => setCaptchaVerifier(null));

describe('happy path', () => {
  it('creates a website lead with consent, attribution and a note, and says only "thanks"', async () => {
    const form = await mkForm({ thankYouMessage: 'Thanks, we will call.' });
    const phone = nextPhone();
    const r = await submit(
      form.formKey,
      valid({
        phone,
        email: 'Rahim@Example.com',
        message: 'Call me after 5pm',
        utm_source: 'facebook',
        utm_campaign: 'spring',
        fbclid: 'IwAR123',
        fbc: 'fb.1.1700000000.IwAR123',
        fbp: 'fb.1.1700000000.99',
        landing_page: 'https://www.example.com/lp?utm_source=facebook',
      }),
    );
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      success: true,
      data: { ok: true, message: 'Thanks, we will call.', redirect: null },
    });
    expect(JSON.stringify(r.json)).not.toMatch(/duplicate|leadId|"id"/);
    expect(r.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();

    const lead = await LeadModel.findOne({});
    expect(lead).toMatchObject({
      name: 'Rahim Uddin',
      source: 'website',
      sourceDetail: 'Landing page',
      emails: ['rahim@example.com'],
      createdBy: null,
      consent: { marketing: true, whatsapp: false, source: `form:${form.formKey}` },
    });
    const attribution = await LeadAttributionModel.findOne({ leadId: lead?._id }).lean();
    expect(attribution?.firstTouch).toMatchObject({
      utmSource: 'facebook',
      utmCampaign: 'spring',
      fbclid: 'IwAR123',
      fbc: 'fb.1.1700000000.IwAR123',
      fbp: 'fb.1.1700000000.99',
      formId: form.formKey,
      formName: 'Landing page',
      source: 'website',
    });
    const notes = await LeadActivityModel.find({ leadId: lead?._id }).lean();
    expect(notes.map((n) => n.summary)).toContain('Message from the form: Call me after 5pm');
    expect((await LeadFormModel.findById(form.id))?.submissionCount).toBe(1);
    expect(await auditActions({ action: 'lead.created' })).toEqual(['lead.created']);
  });

  it('a Meta-attributed website lead with consent is queued for the Conversions API', async () => {
    const form = await mkForm();
    await submit(form.formKey, valid({ fbclid: 'IwAR1' }));
    const rows = await OutboxEventModel.find({}).lean();
    expect(rows.map((r) => r.destination)).toEqual(['meta_capi']);
  });

  it('assigns with the form rule (round robin over its agents)', async () => {
    const a = await makeActor(['AGENT']);
    const b = await makeActor(['AGENT']);
    const form = await mkForm({ assignment: { strategy: 'round_robin', agentIds: [a.id, b.id] } });
    for (let i = 0; i < 4; i += 1) await submit(form.formKey, valid());
    const owners = (await LeadModel.find({}).lean()).map((l) => String(l.ownerId));
    expect(owners.filter((o) => o === a.id)).toHaveLength(2);
    expect(owners.filter((o) => o === b.id)).toHaveLength(2);
  });

  it('records WhatsApp consent only when the form asks for it', async () => {
    const form = await mkForm({ consentWhatsapp: true });
    await submit(form.formKey, valid());
    expect((await LeadModel.findOne({}))?.consent).toMatchObject({
      marketing: true,
      whatsapp: true,
    });
  });

  it('links the form project as the lead interest', async () => {
    const { ProjectModel } = await import('../../models/project.model');
    await ProjectModel.init();
    const project = await ProjectModel.create({
      name: 'Tower',
      location: { city: 'Dhaka' },
      type: 'RESIDENTIAL',
      status: 'ONGOING',
    });
    const form = await mkForm({ projectId: String(project._id) });
    await submit(form.formKey, valid());
    expect((await LeadModel.findOne({}))?.projectInterestIds.map(String)).toEqual([
      String(project._id),
    ]);
  });
});

describe('duplicates through the Step 6 dedupe', () => {
  it('a known phone is merged, never duplicated, and the visitor learns nothing', async () => {
    const form = await mkForm();
    const phone = nextPhone();
    const first = await submit(form.formKey, valid({ phone }));
    const second = await submit(form.formKey, valid({ phone, email: 'new@example.com' }));
    expect(second.json).toEqual(first.json);
    expect(await LeadModel.countDocuments({})).toBe(1);
    const lead = await LeadModel.findOne({});
    expect(lead?.duplicateCount).toBe(1);
    expect(lead?.emails).toEqual(['new@example.com']);
    expect((await LeadAttributionModel.findOne({ leadId: lead?._id }))?.touchpoints).toHaveLength(
      2,
    );
  });

  it('twenty different submissions of one phone at the same time make one lead', async () => {
    const form = await mkForm();
    const phone = nextPhone();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => submit(form.formKey, valid({ phone }))),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await LeadModel.countDocuments({})).toBe(1);
    expect((await LeadModel.findOne({}))?.duplicateCount).toBe(19);
  });
});

describe('replay protection', () => {
  it('the same submission id twice: one lead, one touchpoint, one count, identical answer', async () => {
    const form = await mkForm();
    const body = valid();
    const a = await submit(form.formKey, body);
    const b = await submit(form.formKey, body);
    expect(b.status).toBe(200);
    expect(b.json).toEqual(a.json);
    const lead = await LeadModel.findOne({});
    expect(await LeadModel.countDocuments({})).toBe(1);
    expect(lead?.duplicateCount).toBe(0);
    expect((await LeadAttributionModel.findOne({ leadId: lead?._id }))?.touchpoints).toHaveLength(
      1,
    );
    expect((await LeadFormModel.findById(form.id))?.submissionCount).toBe(1);
    expect(await LeadFormSubmissionModel.countDocuments({})).toBe(1);
  });

  it('twenty concurrent replays of one submission create exactly one lead', async () => {
    const form = await mkForm();
    const body = valid();
    const results = await Promise.all(Array.from({ length: 20 }, () => submit(form.formKey, body)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await LeadModel.countDocuments({})).toBe(1);
    expect((await LeadModel.findOne({}))?.duplicateCount).toBe(0);
    expect((await LeadFormModel.findById(form.id))?.submissionCount).toBe(1);
  });

  it('the Idempotency-Key header works like submissionId', async () => {
    const form = await mkForm();
    const body = { name: 'A B', phone: nextPhone(), consent: true };
    const h = { 'idempotency-key': 'key-0123456789abcdef' };
    await submit(form.formKey, body, { headers: h });
    const again = await submit(form.formKey, body, { headers: h });
    expect(again.status).toBe(200);
    expect((await LeadModel.findOne({}))?.duplicateCount).toBe(0);
  });

  it('without any id, an identical resubmission within minutes is still one touchpoint', async () => {
    const form = await mkForm();
    const body = { name: 'Rahim', phone: nextPhone(), consent: true };
    await submit(form.formKey, body);
    await submit(form.formKey, body);
    expect((await LeadModel.findOne({}))?.duplicateCount).toBe(0);
  });

  it('reusing an id for a different phone is refused', async () => {
    const form = await mkForm();
    const id = sid();
    await submit(form.formKey, valid({ submissionId: id }));
    const r = await submit(form.formKey, valid({ submissionId: id }));
    expect(r.status).toBe(409);
    expect(r.json.error?.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_REUSED);
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('a failed attempt releases the id so the visitor can retry', async () => {
    const form = await mkForm({ captchaRequired: false });
    const id = sid();
    const bad = await submit(form.formKey, valid({ submissionId: id, phone: '123' }));
    expect(bad.status).toBe(422);
    const ok = await submit(form.formKey, valid({ submissionId: id }));
    expect(ok.status).toBe(200);
  });
});

describe('spam and bots', () => {
  it('a filled honeypot gets a normal-looking success and creates nothing', async () => {
    const form = await mkForm();
    const r = await submit(form.formKey, valid({ company_website: 'http://spam.example' }));
    expect(r.status).toBe(200);
    expect(r.json.data.message).toBe(form.thankYouMessage);
    expect(await LeadModel.countDocuments({})).toBe(0);
    expect(await LeadFormSubmissionModel.countDocuments({})).toBe(0);
    expect((await LeadFormModel.findById(form.id))?.submissionCount).toBe(0);
  });

  it.each([
    ['another site', 'https://evil.example'],
    ['a look-alike host', 'https://www.example.com.evil.example'],
    ['http instead of https', 'http://www.example.com'],
    ['another port', 'https://www.example.com:8443'],
    ['the null origin', 'null'],
  ])('rejects %s', async (_n, origin) => {
    const form = await mkForm();
    const r = await submit(form.formKey, valid(), { origin });
    expect(r.status).toBe(403);
    expect(r.json.error?.code).toBe(ERROR_CODES.ORIGIN_NOT_ALLOWED);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('rejects a request with no Origin or Referer, accepts the Referer of an allowed page', async () => {
    const form = await mkForm();
    const none = await submit(form.formKey, valid(), { origin: null });
    expect(none.json.error?.code).toBe(ERROR_CODES.ORIGIN_NOT_ALLOWED);
    const viaReferer = await submit(form.formKey, valid(), {
      origin: null,
      referer: `${ORIGIN}/contact?x=1`,
    });
    expect(viaReferer.status).toBe(200);
  });

  it('rate limits per IP and form, and still lets CORS-aware clients read the 429', async () => {
    const form = await mkForm();
    const ip = '203.0.113.7';
    const codes: number[] = [];
    let last!: Awaited<ReturnType<typeof submit>>;
    for (let i = 0; i < 7; i += 1) {
      last = await submit(form.formKey, valid(), { ip });
      codes.push(last.status);
    }
    expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(last.json.error?.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(last.headers.get('retry-after')).toBeTruthy();
    expect(last.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(await LeadModel.countDocuments({})).toBe(5);
    // another visitor is not affected
    expect((await submit(form.formKey, valid(), { ip: '203.0.113.8' })).status).toBe(200);
  });

  it('has a per-form ceiling for a distributed flood', async () => {
    process.env.PUBLIC_FORM_GLOBAL_LIMIT = '3';
    resetConfigCache();
    try {
      const form = await mkForm();
      const codes: number[] = [];
      for (let i = 0; i < 5; i += 1) codes.push((await submit(form.formKey, valid())).status);
      expect(codes).toEqual([200, 200, 200, 429, 429]);
    } finally {
      delete process.env.PUBLIC_FORM_GLOBAL_LIMIT;
      resetConfigCache();
    }
  });

  it('a paused form refuses, a deleted or unknown one does not exist', async () => {
    const form = await mkForm({ status: 'paused' });
    const paused = await submit(form.formKey, valid());
    expect(paused.status).toBe(403);
    expect(paused.json.error?.code).toBe(ERROR_CODES.FORM_PAUSED);
    const live = await mkForm();
    await deleteLeadForm(admin.actor, live.id, meta);
    expect((await submit(live.formKey, valid())).status).toBe(404);
    expect((await submit('lf_' + 'x'.repeat(22), valid())).status).toBe(404);
    expect((await submit('nope', valid())).status).toBe(404);
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('ignores fields the form does not have (no budget, no tags, no owner)', async () => {
    const form = await mkForm();
    await submit(
      form.formKey,
      valid({
        budgetMax: '99999',
        ownerId: admin.id,
        stage: 'sold',
        tags: ['vip'],
        source: 'partner',
      }),
    );
    const lead = await LeadModel.findOne({});
    expect(lead).toMatchObject({ budgetMax: null, stage: 'new', source: 'website', tags: [] });
    expect(lead?.ownerId).toBeNull();
  });

  it('does not let __proto__ keys pollute anything', async () => {
    const form = await mkForm();
    const r = await submit(form.formKey, null, {
      raw:
        '{"__proto__":{"polluted":true},"name":"A B","phone":"' + nextPhone() + '","consent":true}',
    });
    expect(r.status).toBe(200);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects wrong content types, bad JSON, arrays and oversized bodies', async () => {
    const form = await mkForm();
    const t = await submit(form.formKey, 'x', { type: 'text/plain' });
    expect(t.status).toBe(400);
    const j = await submit(form.formKey, null, { raw: '{nope' });
    expect(j.json.error?.code).toBe(ERROR_CODES.INVALID_JSON);
    const a = await submit(form.formKey, [1, 2]);
    expect(a.json.error?.code).toBe(ERROR_CODES.INVALID_JSON);
    const big = await submit(form.formKey, valid({ message: 'x'.repeat(30_000) }));
    expect(big.json.error?.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
    expect(await LeadModel.countDocuments({})).toBe(0);
  });
});

describe('captcha hook', () => {
  it('fails closed when a form needs a captcha and none is registered', async () => {
    const form = await mkForm({ captchaRequired: true });
    const r = await submit(form.formKey, valid());
    expect(r.status).toBe(503);
    expect(r.json.error?.code).toBe(ERROR_CODES.CAPTCHA_UNAVAILABLE);
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('calls the verifier with the token, the ip and the form key', async () => {
    const form = await mkForm({ captchaRequired: true });
    const seen: unknown[] = [];
    setCaptchaVerifier({
      verify: async (token, ctx) => {
        seen.push([token, ctx]);
        return token === 'good';
      },
    });
    const bad = await submit(form.formKey, valid({ captchaToken: 'bad' }), { ip: '198.51.100.1' });
    expect(bad.status).toBe(400);
    expect(bad.json.error?.code).toBe(ERROR_CODES.CAPTCHA_FAILED);
    const good = await submit(form.formKey, valid({ captchaToken: 'good' }), {
      ip: '198.51.100.1',
    });
    expect(good.status).toBe(200);
    expect(seen[1]).toEqual(['good', { ip: '198.51.100.1', formKey: form.formKey }]);
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('treats a verifier outage as unavailable, not as a pass', async () => {
    const form = await mkForm({ captchaRequired: true });
    setCaptchaVerifier({
      verify: async () => {
        throw new Error('provider down');
      },
    });
    expect((await submit(form.formKey, valid())).json.error?.code).toBe(
      ERROR_CODES.CAPTCHA_UNAVAILABLE,
    );
  });

  it('is not consulted when the form does not need it', async () => {
    const form = await mkForm();
    let called = false;
    setCaptchaVerifier({
      verify: async () => {
        called = true;
        return false;
      },
    });
    expect((await submit(form.formKey, valid())).status).toBe(200);
    expect(called).toBe(false);
  });
});

describe('consent and validation', () => {
  it.each([
    ['missing', undefined],
    ['false', false],
    ['the string "false"', 'false'],
    ['0', 0],
    ['empty string', ''],
  ])('rejects consent that is %s and stores nothing', async (_n, consent) => {
    const form = await mkForm();
    const body = valid();
    if (consent === undefined) delete (body as Record<string, unknown>).consent;
    else (body as Record<string, unknown>).consent = consent;
    const r = await submit(form.formKey, body);
    expect(r.status).toBe(422);
    expect(r.json.error?.code).toBe(ERROR_CODES.CONSENT_REQUIRED);
    expect(r.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(await LeadModel.countDocuments({})).toBe(0);
    expect(await LeadFormSubmissionModel.countDocuments({})).toBe(0);
  });

  it('reports which fields are wrong', async () => {
    const form = await mkForm();
    const r = await submit(form.formKey, valid({ name: '', phone: '12', email: 'nope' }));
    expect(r.status).toBe(422);
    const paths = (r.json.error?.details as Array<{ path: string }>).map((d) => d.path).sort();
    expect(paths).toEqual(['email', 'name', 'phone']);
  });
});

describe('XSS payloads', () => {
  it('stores every text field as plain text and never executes or reflects it', async () => {
    const form = await mkForm({
      thankYouMessage: `Thanks ${XSS}`,
    });
    const r = await submit(
      form.formKey,
      valid({
        name: XSS,
        email: `a${'@'}example.com`,
        message: XSS,
        utm_source: XSS,
        utm_campaign: XSS,
        landing_page: `https://www.example.com/?q=${encodeURIComponent(XSS)}`,
      }),
    );
    expect(r.status).toBe(200);
    const lead = await LeadModel.findOne({});
    expect(lead?.name).toBe(XSS); // stored verbatim: escaping is the job of every output
    const att = await LeadAttributionModel.findOne({ leadId: lead?._id }).lean();
    expect(att?.firstTouch?.utmSource).toBe(XSS.slice(0, 200));

    // The only HTML this API produces (the result page of a plain form post) escapes it.
    const page = await post(
      form.formKey,
      `name=${encodeURIComponent(XSS)}&phone=${nextPhone()}&consent=on&submissionId=${sid()}`,
      { type: 'application/x-www-form-urlencoded', accept: 'text/html' },
    );
    const html = await page.text();
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)');
  });

  it('the JSON answer is served as JSON with nosniff', async () => {
    const form = await mkForm({ thankYouMessage: XSS });
    const res = await post(form.formKey, valid());
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('plain HTML form posts (no JavaScript)', () => {
  const urlencoded = (o: Record<string, string>) => new URLSearchParams(o).toString();

  it('shows a thank-you page', async () => {
    const form = await mkForm({ thankYouMessage: 'Thank you!' });
    const res = await post(
      form.formKey,
      urlencoded({ name: 'Rahim', phone: nextPhone(), consent: 'on', submissionId: sid() }),
      { type: 'application/x-www-form-urlencoded', accept: 'text/html,application/xhtml+xml' },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Thank you!');
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('redirects with 303 to the thank-you url', async () => {
    const form = await mkForm({ thankYouUrl: 'https://www.example.com/thanks' });
    const res = await post(
      form.formKey,
      urlencoded({ name: 'Rahim', phone: nextPhone(), consent: 'on' }),
      { type: 'application/x-www-form-urlencoded', accept: 'text/html' },
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://www.example.com/thanks');
  });

  it('shows an error page with the right status when consent is missing', async () => {
    const form = await mkForm();
    const res = await post(form.formKey, urlencoded({ name: 'Rahim', phone: nextPhone() }), {
      type: 'application/x-www-form-urlencoded',
      accept: 'text/html',
    });
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('Consent is required');
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('a form post still answers JSON when the client asks for JSON', async () => {
    const form = await mkForm();
    const res = await post(
      form.formKey,
      urlencoded({ name: 'Rahim', phone: nextPhone(), consent: 'on' }),
      { type: 'application/x-www-form-urlencoded', accept: 'application/json' },
    );
    expect(((await res.json()) as Json).success).toBe(true);
  });
});

describe('public config, preflight and the embed script', () => {
  const getConfig = (formKey: string, origin: string | null = ORIGIN) =>
    configGET(
      new NextRequest(`http://localhost/api/public/forms/${formKey}`, {
        headers: { 'x-forwarded-for': freshIp(), ...(origin ? { origin } : {}) },
      }),
      { params: Promise.resolve({ formKey }) },
    );

  it('returns only what is needed to draw the form', async () => {
    const form = await mkForm();
    const res = await getConfig(form.formKey);
    const json = (await res.json()) as Json;
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(Object.keys(json.data).sort()).toEqual([
      'captchaRequired',
      'consentText',
      'fields',
      'formKey',
      'name',
      'thankYouMessage',
    ]);
    expect(JSON.stringify(json)).not.toContain('allowedOrigins');
  });

  it('refuses other origins, paused and unknown forms', async () => {
    const form = await mkForm();
    expect((await getConfig(form.formKey, 'https://evil.example')).status).toBe(403);
    expect((await getConfig(form.formKey, null)).status).toBe(403);
    expect((await getConfig('lf_' + 'y'.repeat(22))).status).toBe(404);
    const paused = await mkForm({ status: 'paused' });
    expect((await getConfig(paused.formKey)).status).toBe(403);
  });

  it('answers preflight only for allowed origins', async () => {
    const form = await mkForm();
    const pre = (origin: string) =>
      leadOPTIONS(
        new NextRequest(`http://localhost/api/public/leads/${form.formKey}`, {
          method: 'OPTIONS',
          headers: { origin, 'access-control-request-method': 'POST' },
        }),
        { params: Promise.resolve({ formKey: form.formKey }) },
      );
    const ok = await pre(ORIGIN);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-methods')).toContain('POST');
    const bad = await pre('https://evil.example');
    expect(bad.status).toBe(204);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    const cfg = await configOPTIONS(
      new NextRequest('http://localhost/x', { method: 'OPTIONS', headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ formKey: form.formKey }) },
    );
    expect(cfg.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });

  it('serves the embed script as cacheable JavaScript that other sites may load', async () => {
    const res = embedGET();
    expect(res.headers.get('content-type')).toContain('application/javascript');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const text = await res.text();
    expect(text).toContain('/api/public/leads/');
    expect(text).not.toMatch(/innerHTML|document\.write|eval\(/);
  });
});
