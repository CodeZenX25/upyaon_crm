import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Types } from 'mongoose';
import type { UpdateMetaFormBody } from '@re-crm/shared';
import { MemoryEmailProvider, setEmailProvider } from '../../email/provider';
import { setLogSink } from '../../lib/logger';
import { AuditLogModel } from '../../models/audit-log.model';
import { LeadActivityModel } from '../../models/lead-activity.model';
import { LeadAttributionModel } from '../../models/lead-attribution.model';
import { LeadModel } from '../../models/lead.model';
import { MetaConnectionModel } from '../../models/meta-connection.model';
import { MetaFormModel } from '../../models/meta-form.model';
import { MetaSyncRunModel } from '../../models/meta-sync-run.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { WebhookEventModel } from '../../models/webhook-event.model';
import { meta } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import {
  APP_ID,
  FORM_ID,
  FakeGraph,
  PAGE_ID,
  PAGE_TOKEN,
  fakeLead,
  graphError,
  notification,
  setMetaEnv,
} from '../../test/fake-graph';
import { codeOf } from '../../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../../test/lead-helpers';
import type { TestActor } from '../../test/lead-helpers';
import { deleteLead } from '../lead.service';
import {
  connectPage,
  deliverTokenAlert,
  disconnectPage,
  getMetaHealth,
  requestReconcile,
  runDueTokenChecks,
} from './connection.service';
import { jobErrorOf } from './errors';
import { listMetaForms, updateMetaForm } from './form.service';
import { MetaGraphError } from './graph';
import { listFailedJobs, retryFailedJobs } from './jobs.service';
import { parseNotification, processLeadgenJob, receiveLeadgen } from './leadgen.service';
import { runDueReconciliations } from './reconcile.service';

let graph: FakeGraph;
let admin: TestActor;
const body = { pageId: PAGE_ID, appId: APP_ID, accessToken: PAGE_TOKEN };
const connect = () => connectPage(admin.actor, body, meta);
const arrive = (...ids: string[]) =>
  receiveLeadgen(parseNotification(Buffer.from(notification(...ids))), 'webhook');
const deadLetter = (leadgenId: string, lastError: string) =>
  OutboxEventModel.updateOne(
    { aggregateId: leadgenId },
    { $set: { status: 'failed', attempts: 8, lastError } },
  );
const touchOf = async (leadId: Types.ObjectId | undefined) =>
  LeadAttributionModel.findOne({ leadId }).lean();
const params = (q = '') => new URLSearchParams(q);
const NOW = new Date('2026-12-21T00:00:00Z');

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
  graph = new FakeGraph();
  vi.stubGlobal('fetch', graph.fetch);
  admin = await makeActor(['ADMIN']);
});

describe('connecting a page', () => {
  it('stores the token encrypted and never returns it', async () => {
    const c = await connect();
    expect(c).toMatchObject({ pageName: 'Test Page', status: 'active', webhookSubscribed: true });
    expect(JSON.stringify([c, await getMetaHealth(admin.actor)])).not.toContain(PAGE_TOKEN);
    const raw = JSON.stringify(await MetaConnectionModel.collection.find({}).toArray());
    expect(raw).not.toContain(PAGE_TOKEN);
    expect(raw).toContain('v1.');
    expect(await MetaConnectionModel.findOne({}).lean()).not.toHaveProperty('accessTokenEnc');
    const audit = JSON.stringify(await AuditLogModel.find({ action: 'meta.connected' }).lean());
    expect(audit).toContain(PAGE_ID);
    expect(audit).not.toContain(PAGE_TOKEN);
  });

  it("stores the page's own token when a user token is given, and updates in place", async () => {
    await connect();
    graph.failNext(new RegExp(`^${PAGE_ID}$`), () =>
      Response.json({ id: PAGE_ID, name: 'Renamed', access_token: 'EAAderived-page-token-000' }),
    );
    await connect();
    expect(await MetaConnectionModel.countDocuments({})).toBe(1);
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    expect(graph.calls.at(-1)?.auth).toBe('Bearer EAAderived-page-token-000');
  });

  it('refuses a bad token, a token of another app and people without permission', async () => {
    graph.token.is_valid = false;
    expect(await codeOf(connect)).toBe('META_TOKEN_REJECTED');
    graph.token = { ...graph.token, is_valid: true, app_id: '1' };
    expect(await codeOf(connect)).toBe('META_TOKEN_REJECTED');
    graph.failNext(/debug_token/, () => graphError(2, 500));
    expect(await codeOf(connect)).toBe('META_UNAVAILABLE');
    const manager = await makeActor(['SALES_MANAGER', 'MARKETING']);
    expect(await codeOf(() => connectPage(manager.actor, body, meta))).toBe('FORBIDDEN');
    expect(await MetaConnectionModel.countDocuments({})).toBe(0);
    setMetaEnv(false);
    try {
      expect(await codeOf(connect)).toBe('META_NOT_CONFIGURED');
      expect((await getMetaHealth(admin.actor)).missingConfig).toHaveLength(4);
    } finally {
      setMetaEnv();
    }
  });

  it('still connects when the webhook subscription fails, and says so', async () => {
    graph.failNext(/subscribed_apps/, () => graphError(200, 403));
    expect((await connect()).webhookSubscribed).toBe(false);
  });

  it('disconnect wipes the token, and the page can be connected again', async () => {
    const c = await connect();
    const agent = await makeActor(['AGENT']);
    expect(await codeOf(() => disconnectPage(agent.actor, c.id, meta))).toBe('FORBIDDEN');
    await disconnectPage(admin.actor, c.id, meta);
    expect((await MetaConnectionModel.collection.findOne({}))?.accessTokenEnc).toBe('');
    expect(await codeOf(() => disconnectPage(admin.actor, c.id, meta))).toBe('NOT_FOUND');
    expect((await connect()).id).not.toBe(c.id);
  });
});

describe('receiving notifications', () => {
  it('stores an event and its job once, however often and however parallel it is delivered', async () => {
    await Promise.all(Array.from({ length: 8 }, () => arrive('901', '902')));
    await arrive('901');
    expect(await WebhookEventModel.countDocuments({})).toBe(2);
    expect(await OutboxEventModel.countDocuments({ destination: 'meta_leadgen' })).toBe(2);
    const ev = await WebhookEventModel.findOne({ leadgenId: '901' }).lean();
    expect(ev).toMatchObject({ status: 'received', pageId: PAGE_ID, formId: FORM_ID });
    expect(ev?.deliveries).toBeGreaterThan(1);
  });

  it('keeps ids exact when Meta sends them as large JSON numbers', () => {
    const raw = `{"object":"page","entry":[{"changes":[{"field":"leadgen","value":{"leadgen_id":12345678901234567891,"page_id":${PAGE_ID},"form_id":98765432109876543}}]}]}`;
    expect(parseNotification(Buffer.from(raw))).toMatchObject([
      { leadgenId: '12345678901234567891', pageId: PAGE_ID, formId: '98765432109876543' },
    ]);
  });

  it('ignores other objects, other fields and unusable ids', () => {
    const of = (o: unknown) => parseNotification(Buffer.from(JSON.stringify(o)));
    const change = (field: string, value: unknown) => ({
      entry: [{ changes: [{ field, value }] }],
    });
    expect(of({ object: 'user', ...change('leadgen', { leadgen_id: 1, page_id: 1 }) })).toEqual([]);
    expect(of({ object: 'page', ...change('feed', {}) })).toEqual([]);
    expect(of({ object: 'page', ...change('leadgen', { leadgen_id: { $ne: 1 } }) })).toEqual([]);
    expect(of([])).toEqual([]);
  });
});

describe('processing a lead', () => {
  it('creates the lead with its attribution, its own time and every answer', async () => {
    await connect();
    const lead = fakeLead(
      {},
      { email: 'Person@Example.com', 'which_floor_do_you_prefer?': 'Top <b>floor</b>' },
    );
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);

    const saved = await LeadModel.findOne({ metaLeadId: lead.id }).lean();
    expect(saved).toMatchObject({
      source: 'meta_lead_ad',
      sourceDetail: 'Booking campaign',
      emails: ['person@example.com'],
      extraAnswers: [
        {
          key: 'which_floor_do_you_prefer?',
          rawValue: 'Top <b>floor</b>',
          label: 'which floor do you prefer?',
          value: 'Top <b>floor</b>',
          field: null,
        },
      ],
      consent: {
        marketing: true,
        whatsapp: false,
        source: 'meta_lead_form',
        formId: FORM_ID,
        timestamp: new Date('2026-12-20T10:00:00Z'),
      },
      createdAt: new Date('2026-12-20T10:00:00Z'),
    });
    expect((await touchOf(saved?._id))?.firstTouch).toMatchObject({
      campaignId: '2200000000000001',
      adsetId: '4400000000000001',
      adId: '3300000000000001',
      formId: FORM_ID,
      formName: 'Booking form',
      platform: 'fb',
      isOrganic: false,
      at: new Date('2026-12-20T10:00:00Z'),
    });
    expect(await WebhookEventModel.findOne({ leadgenId: lead.id }).lean()).toMatchObject({
      status: 'processed',
      leadId: saved?._id,
    });
    // The gate towards Meta reads the consent that was just recorded.
    expect(await OutboxEventModel.countDocuments({ destination: 'meta_capi' })).toBe(1);
    // Token in the header with a proof; never in the URL.
    for (const c of graph.calls.filter((x) => x.path !== 'debug_token')) {
      expect(c.url).not.toContain(PAGE_TOKEN);
      expect(c.url).toContain('appsecret_proof=');
      expect(c.auth).toBe(`Bearer ${PAGE_TOKEN}`);
    }
  });

  it('reads Bangla answers into lead fields and keeps the words and the raw keys', async () => {
    await connect();
    const lead = fakeLead(
      {},
      {
        'আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?': '৩_মাসের_মধ্যে',
        'আপনার_বাজেট_কত?': '৫০-৬০_লাখ',
        'কোন_এলাকায়_ফ্ল্যাট_চান?': 'বসুন্ধরা_আবাসিক',
        'ফ্ল্যাটের_সাইজ?': '১২০০-১৫০০_স্কয়ার_ফিট',
      },
    );
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    const saved = await LeadModel.findOne({ metaLeadId: lead.id }).lean();
    expect(saved).toMatchObject({
      timeline: 'within_3_months',
      budgetMin: 5_000_000,
      budgetMax: 6_000_000,
      locationPreference: 'বসুন্ধরা আবাসিক',
      flatSize: null, // a range is not one size
    });
    expect(saved?.extraAnswers[0]).toEqual({
      key: 'আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?',
      rawValue: '৩_মাসের_মধ্যে',
      label: 'আপনি কবে নাগাদ ফ্ল্যাট কিনতে চান?',
      value: '৩ মাসের মধ্যে',
      field: 'timeline',
    });
    expect(saved?.extraAnswers.map((a) => a.field)).toEqual([
      'timeline',
      'budgetMax',
      'locationPreference',
      null,
    ]);
  });

  it('records the same consent when the daily check or a manual retry brings the lead', async () => {
    const c = await connect();
    await MetaConnectionModel.updateOne({ _id: c.id }, { $set: { nextReconcileAt: NOW } });
    const checked = fakeLead();
    graph.add(checked);
    await runDueReconciliations(NOW);
    await processLeadgenJob(checked.id);
    const retried = fakeLead();
    graph.add(retried);
    await arrive(retried.id);
    await deadLetter(retried.id, 'MetaGraphError: GRAPH_UNAVAILABLE');
    await retryFailedJobs(admin.actor, null, meta);
    await processLeadgenJob(retried.id);
    for (const { id } of [checked, retried])
      expect((await LeadModel.findOne({ metaLeadId: id }).lean())?.consent).toEqual({
        marketing: true,
        whatsapp: false,
        source: 'meta_lead_form',
        formId: FORM_ID,
        timestamp: new Date('2026-12-20T10:00:00Z'),
      });
  });

  it('an older form does not undo a later "no"', async () => {
    await connect();
    const existing = await insertLead({ phone: '01711998866' });
    const no = { marketing: false, whatsapp: false, source: 'manual_update', formId: null };
    await LeadModel.updateOne(
      { _id: existing._id },
      { $set: { consent: { ...no, timestamp: new Date('2026-12-25') } } },
    );
    const lead = fakeLead({}, { phone_number: '01711998866' });
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    expect((await LeadModel.findById(existing._id).lean())?.consent).toMatchObject(no);
  });

  it('runs twice or in parallel without a second lead or touch', async () => {
    await connect();
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    await Promise.all([1, 2, 3].map(() => processLeadgenJob(lead.id)));
    await WebhookEventModel.updateOne({ leadgenId: lead.id }, { $set: { status: 'received' } });
    await processLeadgenJob(lead.id);
    const leads = await LeadModel.find({}).lean();
    expect(leads).toHaveLength(1);
    expect(leads[0]?.duplicateCount).toBe(0);
    expect((await touchOf(leads[0]?._id))?.touchpoints).toHaveLength(1);
  });

  it('orders touches by when the forms were sent, not by when events arrive', async () => {
    await connect();
    const answers = { phone_number: '+8801711223344' };
    const older = fakeLead(
      { created_time: '2026-12-01T00:00:00+0000', campaign_name: 'Old' },
      answers,
    );
    const newer = fakeLead(
      { created_time: '2026-12-10T00:00:00+0000', campaign_name: 'New' },
      answers,
    );
    graph.add(older, newer);
    await arrive(newer.id);
    await arrive(older.id);
    await processLeadgenJob(newer.id);
    await processLeadgenJob(older.id);
    const leads = await LeadModel.find({}).lean();
    expect(leads).toHaveLength(1);
    const a = await touchOf(leads[0]?._id);
    expect(a?.firstTouch?.campaignName).toBe('Old');
    expect(a?.lastTouch?.campaignName).toBe('New');
    expect(a?.touchpoints.map((t) => t.campaignName)).toEqual(['Old', 'New']);
  });

  it('adds to a lead that is already in the CRM without overwriting it', async () => {
    await connect();
    const existing = await insertLead({ name: 'Known Person', phone: '01711998877' });
    await LeadModel.updateOne(
      { _id: existing._id },
      { $set: { 'consent.marketing': true, 'consent.timestamp': new Date('2026-01-01') } },
    );
    const lead = fakeLead({}, { phone_number: '01711998877', colour: 'blue' });
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    const after = await LeadModel.findById(existing._id).lean();
    expect(after).toMatchObject({
      name: 'Known Person',
      source: 'manual',
      metaLeadId: lead.id,
      extraAnswers: [{ key: 'colour', value: 'blue' }],
      consent: { marketing: true, source: 'meta_lead_form', formId: FORM_ID },
      duplicateCount: 1,
    });
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('does not bring back a deleted lead or import a file lead twice', async () => {
    await connect();
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    const saved = await LeadModel.findOne({}).lean();
    await deleteLead(admin.actor, String(saved?._id), meta);
    await WebhookEventModel.updateOne({ leadgenId: lead.id }, { $set: { status: 'received' } });
    await processLeadgenJob(lead.id);
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('ignores test leads and keeps leads without a phone number in the failed list', async () => {
    await connect();
    const dummy = '<test lead: dummy data for x>';
    const test = fakeLead({}, { full_name: dummy, phone_number: dummy });
    const noPhone = fakeLead({}, { phone_number: 'call me' });
    graph.add(test, noPhone);
    await arrive(test.id, noPhone.id);
    await processLeadgenJob(test.id);
    expect(await WebhookEventModel.findOne({ leadgenId: test.id }).lean()).toMatchObject({
      status: 'ignored',
    });
    await expect(processLeadgenJob(noPhone.id)).rejects.toMatchObject({
      code: 'NO_VALID_PHONE',
      permanent: true,
    });
    expect(await LeadModel.countDocuments({})).toBe(0);
  });

  it('builds a name from two parts, or uses a placeholder', async () => {
    await connect();
    const base = { form_id: FORM_ID };
    const two = fakeLead({
      ...base,
      field_data: [
        { name: 'first_name', values: ['Karim'] },
        { name: 'last_name', values: ['Uddin'] },
        { name: 'phone_number', values: ['01711000201'] },
      ],
    });
    const none = fakeLead({
      ...base,
      field_data: [{ name: 'phone_number', values: ['01711000202'] }],
    });
    graph.add(two, none);
    await arrive(two.id, none.id);
    await processLeadgenJob(two.id);
    await processLeadgenJob(none.id);
    expect((await LeadModel.find({}).sort({ metaLeadId: 1 })).map((l) => l.name)).toEqual([
      'Karim Uddin',
      'Meta lead',
    ]);
  });

  it('reports Graph API failures by kind, without message, token or phone number', async () => {
    await connect();
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    const cases: Array<[() => Response, string]> = [
      [() => graphError(1, 500), 'GRAPH_UNAVAILABLE'],
      [() => new Response('<html>', { status: 502 }), 'GRAPH_UNAVAILABLE'],
      [() => new Response('<html>'), 'INVALID_RESPONSE'],
      [() => graphError(10, 403), 'GRAPH_REJECTED'],
      [
        () => {
          throw new TypeError('fetch failed');
        },
        'GRAPH_UNAVAILABLE',
      ],
    ];
    for (const [answer, kind] of cases) {
      graph.failNext(new RegExp(`^${lead.id}$`), answer);
      const err = await processLeadgenJob(lead.id).catch((e: unknown) => e as Error);
      expect(err).toBeInstanceOf(MetaGraphError);
      expect(err).toMatchObject({ kind });
      expect(String(err)).not.toMatch(/EAA|88017/);
    }
    graph.failNext(new RegExp(`^${lead.id}$`), () =>
      graphError(4, 400, {
        'x-business-use-case-usage':
          '{"1":[{"type":"leadgen","estimated_time_to_regain_access":19}]}',
      }),
    );
    await expect(processLeadgenJob(lead.id)).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
      retryAfterMs: 19 * 60_000,
    });
    await processLeadgenJob(lead.id); // and then it works
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('fails without a connection, and connecting the page starts the job again', async () => {
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    await expect(processLeadgenJob(lead.id)).rejects.toMatchObject({ code: 'NO_CONNECTION' });
    await deadLetter(lead.id, 'MetaLeadJobError: NO_CONNECTION');
    await connect();
    expect(await OutboxEventModel.findOne({ aggregateId: lead.id }).lean()).toMatchObject({
      status: 'pending',
      attempts: 0,
    });
  });
});

describe('form mapping', () => {
  const update = (id: string, over: Partial<UpdateMetaFormBody> = {}, who = admin) =>
    updateMetaForm(
      who.actor,
      id,
      {
        mapping: { name: 'full_name', phone: 'phone_number' },
        consentWhatsapp: false,
        ...over,
      },
      meta,
    );

  it('learns the questions, and a saved mapping applies to the next lead', async () => {
    await connect();
    const answers = { 'kothay_chan?': 'Dhanmondi', 'budget_koto?': '6000000' };
    const first = fakeLead({}, answers);
    graph.add(first);
    await arrive(first.id);
    await processLeadgenJob(first.id);
    const [form] = (await listMetaForms(admin.actor, params())).items;
    expect(form).toMatchObject({
      formId: FORM_ID,
      name: 'Booking form',
      reviewed: false,
      mapping: { name: 'full_name', phone: 'phone_number' },
    });
    expect(form?.questions.map((q) => q.key)).toContain('kothay_chan?');

    const saved = await update(form?.id as string, {
      mapping: {
        name: 'full_name',
        phone: 'phone_number',
        locationPreference: 'kothay_chan?',
        budgetMax: 'budget_koto?',
      },
      consentWhatsapp: true,
    });
    expect(saved.reviewed).toBe(true);

    // This lead also has a question nobody has seen before.
    const second = fakeLead({}, { ...answers, 'new_question?': 'yes' });
    graph.add(second);
    await arrive(second.id);
    await processLeadgenJob(second.id);
    expect(await LeadModel.findOne({ metaLeadId: second.id }).lean()).toMatchObject({
      locationPreference: 'Dhanmondi',
      budgetMax: 6_000_000,
      consent: { marketing: true, whatsapp: true, source: 'meta_lead_form' },
    });
    const extra = (await LeadModel.findOne({ metaLeadId: second.id }).lean())?.extraAnswers;
    expect(extra?.filter((a) => !a.field)).toMatchObject([
      { label: 'new question?', value: 'yes' },
    ]);
    const keys = (await MetaFormModel.findOne({}).lean())?.questions.map((q) => q.key);
    expect(keys?.filter((k) => k === 'new_question?')).toHaveLength(1);
  });

  it('an unticked box on the form means no consent', async () => {
    await connect();
    await runDueReconciliations(new Date());
    const form = await MetaFormModel.findOneAndUpdate(
      { formId: FORM_ID },
      { $set: { consentWhatsapp: true } },
    );
    expect(form).toBeTruthy();
    const lead = fakeLead({ custom_disclaimer_responses: [{ checkbox_key: 'a', is_checked: '' }] });
    graph.add(lead);
    await arrive(lead.id);
    await processLeadgenJob(lead.id);
    expect((await LeadModel.findOne({}).lean())?.consent).toMatchObject({
      marketing: false,
      whatsapp: false,
      timestamp: null,
    });
    expect(await OutboxEventModel.countDocuments({ destination: 'meta_capi' })).toBe(0);
  });

  it('checks permission, the form and the questions', async () => {
    const f = await MetaFormModel.create({
      formId: FORM_ID,
      pageId: PAGE_ID,
      questions: [
        { key: 'full_name', label: null },
        { key: 'phone_number', label: null },
      ],
    });
    const id = String(f._id);
    const viewer = await makeActor(['VIEWER']);
    const marketing = await makeActor(['MARKETING']);
    expect(await codeOf(() => update(id, {}, viewer))).toBe('FORBIDDEN');
    expect(await codeOf(() => update(id, {}, marketing))).toBe('OK');
    expect(await codeOf(() => update(id, { mapping: { phone: 'nope' } }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await codeOf(() => update('64b000000000000000000001'))).toBe('NOT_FOUND');
    const agent = await makeActor(['AGENT']);
    expect(await codeOf(() => listMetaForms(agent.actor, params()))).toBe('FORBIDDEN');
    expect(await codeOf(() => getMetaHealth(agent.actor))).toBe('FORBIDDEN');
  });
});

describe('failed jobs', () => {
  it('lists them with a reason, and only an admin can retry one or all', async () => {
    await arrive('901', '902', '903');
    await deadLetter('901', 'MetaGraphError: TOKEN_INVALID (http 400, code 190)');
    await deadLetter('902', 'Error: HandlerTimeout after 54000ms');
    const page = await listFailedJobs(admin.actor, params());
    expect(page.items.map((j) => [j.leadgenId, j.error]).sort()).toEqual([
      ['901', 'TOKEN_INVALID'],
      ['902', 'TIMEOUT'],
    ]);
    const marketing = await makeActor(['MARKETING']);
    expect(await codeOf(() => retryFailedJobs(marketing.actor, null, meta))).toBe('FORBIDDEN');
    const id = page.items[0]?.id as string;
    // Two clicks at once: one of them wins.
    const codes = await Promise.all(
      [1, 2].map(() => codeOf(() => retryFailedJobs(admin.actor, id, meta))),
    );
    expect(codes.sort()).toEqual(['NOT_FOUND', 'OK']);
    expect(await retryFailedJobs(admin.actor, null, meta)).toEqual({ retried: 1 });
    expect(await getMetaHealth(admin.actor)).toMatchObject({ failedJobs: 0, pendingJobs: 3 });
    expect(jobErrorOf(null)).toBe('OTHER');
  });
});

describe('reconciliation', () => {
  it('recovers a dropped lead, and a second run finds nothing', async () => {
    const c = await connect();
    const seen = fakeLead();
    const dropped = [fakeLead(), fakeLead(), fakeLead()]; // more than one page of results
    const old = fakeLead({ created_time: '2026-11-01T00:00:00+0000' });
    graph.add(seen, ...dropped, old);
    await arrive(seen.id);
    await processLeadgenJob(seen.id);

    const at = new Date(Date.parse('2026-12-21T00:00:00Z'));
    await MetaConnectionModel.updateOne({ _id: c.id }, { $set: { nextReconcileAt: at } });
    expect(await runDueReconciliations(at)).toBe(1);
    expect(await MetaSyncRunModel.findOne({}).lean()).toMatchObject({
      status: 'completed',
      formsChecked: 1,
      leadsChecked: 4,
      missing: 3,
    });
    for (const l of dropped) {
      expect(await WebhookEventModel.findOne({ leadgenId: l.id }).lean()).toMatchObject({
        origin: 'reconciliation',
      });
      await processLeadgenJob(l.id);
      expect(await LeadModel.countDocuments({ metaLeadId: l.id })).toBe(1);
    }
    // Not due again until tomorrow; then everything is there.
    expect(await runDueReconciliations(at)).toBe(0);
    const tomorrow = new Date(at.getTime() + 25 * 3_600_000);
    expect(await runDueReconciliations(tomorrow)).toBe(1);
    const last = (await getMetaHealth(admin.actor)).connections[0]?.lastRun;
    expect(last).toMatchObject({ status: 'completed', missing: 0 });
    expect(await LeadModel.countDocuments({})).toBe(4);
  });

  it('restarts lost and failed jobs, but not what a retry cannot fix', async () => {
    const c = await connect();
    const [orphan, failed, noPhone, busy] = [fakeLead(), fakeLead(), fakeLead(), fakeLead()];
    graph.add(orphan, failed, noPhone, busy);
    await arrive(orphan.id, failed.id, noPhone.id, busy.id);
    await OutboxEventModel.deleteOne({ aggregateId: orphan.id });
    await deadLetter(failed.id, 'MetaGraphError: GRAPH_UNAVAILABLE (http 500, code 1)');
    await deadLetter(noPhone.id, 'PermanentOutboxError: NO_VALID_PHONE');
    await MetaConnectionModel.updateOne({ _id: c.id }, { $set: { nextReconcileAt: NOW } });
    await runDueReconciliations(NOW);
    expect((await MetaSyncRunModel.findOne({}).lean())?.missing).toBe(2);
    const status = async (id: string) =>
      (await OutboxEventModel.findOne({ aggregateId: id }).lean())?.status;
    expect(await Promise.all([orphan, failed, noPhone, busy].map((l) => status(l.id)))).toEqual([
      'pending',
      'pending',
      'failed',
      'pending',
    ]);
  });

  it('looks back to the last completed run after a long outage', async () => {
    const c = await connect();
    const lead = fakeLead({ created_time: '2026-12-05T00:00:00+0000' });
    graph.add(lead);
    await MetaConnectionModel.updateOne(
      { _id: c.id },
      { $set: { nextReconcileAt: NOW, lastReconciledAt: new Date('2026-12-04T00:00:00Z') } },
    );
    await runDueReconciliations(NOW);
    expect(await WebhookEventModel.countDocuments({ leadgenId: lead.id })).toBe(1);
  });

  it('a check asked for while one is running is not lost', async () => {
    const c = await connect();
    await runDueReconciliations(new Date());
    await requestReconcile(admin.actor, c.id, meta);
    const real = graph.fetch;
    const late = fakeLead({ created_time: new Date().toISOString() });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof real>) => {
      const res = await real(...args);
      if (String(args[0]).includes(`${FORM_ID}/leads`)) {
        // The lists were read already: this lead can only be found by the next run.
        vi.stubGlobal('fetch', real);
        graph.add(late);
        await requestReconcile(admin.actor, c.id, meta);
      }
      return res;
    });
    await runDueReconciliations(new Date());
    expect(await WebhookEventModel.countDocuments({ leadgenId: late.id })).toBe(0);
    expect(await runDueReconciliations(new Date())).toBe(1);
    expect(await WebhookEventModel.countDocuments({ leadgenId: late.id })).toBe(1);
  });

  it('a failed run is recorded and tried again within the hour; workers do not overlap', async () => {
    const c = await connect();
    await MetaConnectionModel.updateOne({ _id: c.id }, { $set: { nextReconcileAt: NOW } });
    graph.failNext(/leadgen_forms/, () => graphError(4));
    const done = await Promise.all([1, 2, 3].map(() => runDueReconciliations(NOW)));
    expect(done.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await MetaSyncRunModel.findOne({}).lean()).toMatchObject({
      status: 'failed',
      errorCode: 'RATE_LIMITED',
    });
    const row = await MetaConnectionModel.findById(c.id).lean();
    expect(row?.lastReconciledAt).toBeNull();
    expect(row?.nextReconcileAt).toEqual(new Date(NOW.getTime() + 3_600_000));

    await requestReconcile(admin.actor, c.id, meta);
    expect(await runDueReconciliations(new Date())).toBe(1);
    expect(await codeOf(() => requestReconcile(admin.actor, 'nope', meta))).toBe('NOT_FOUND');
  });
});

describe('token monitoring', () => {
  const alerts = () => OutboxEventModel.find({ destination: 'email' }).lean();
  const check = async (now: Date) => {
    await MetaConnectionModel.updateMany({}, { $set: { nextTokenCheckAt: now } });
    return runDueTokenChecks(now);
  };
  const inDays = (n: number) => Math.floor(NOW.getTime() / 1000) + n * 86_400;

  it('alerts every admin once per level before the token expires', async () => {
    await makeActor(['ADMIN']);
    await makeActor(['AGENT']);
    await connect();
    graph.token.expires_at = inDays(40);
    await check(NOW);
    expect(await alerts()).toHaveLength(0);
    graph.token.expires_at = inDays(10);
    await check(NOW);
    await check(NOW);
    expect(await alerts()).toHaveLength(2);
    graph.token.expires_at = inDays(2);
    await check(NOW);
    expect(await alerts()).toHaveLength(4);
    expect(await AuditLogModel.countDocuments({ action: 'meta.token_alert' })).toBe(2);
  });

  it('marks a refused token invalid, alerts once, and recovers', async () => {
    await connect();
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    graph.failNext(new RegExp(`^${lead.id}$`), () => graphError(190), 2);
    await expect(processLeadgenJob(lead.id)).rejects.toMatchObject({ kind: 'TOKEN_INVALID' });
    await expect(processLeadgenJob(lead.id)).rejects.toMatchObject({ kind: 'TOKEN_INVALID' });
    expect((await getMetaHealth(admin.actor)).connections[0]?.status).toBe('invalid');
    const sent = await alerts();
    expect(sent).toHaveLength(1);

    const mail = new MemoryEmailProvider();
    setEmailProvider(mail);
    try {
      await deliverTokenAlert(sent[0]?.payload as Record<string, unknown>);
      expect(mail.sent[0]?.subject).toContain('Meta leads have stopped');
      expect(mail.sent[0]?.text).toContain('Test Page');
      expect(JSON.stringify(sent)).not.toContain('@'); // no address in the queue
      await makeActor(['ADMIN']);
      await deliverTokenAlert({
        adminId: '64b000000000000000000001',
        connectionId: '64b000000000000000000001',
      });
      expect(mail.sent).toHaveLength(1);
    } finally {
      setEmailProvider(undefined);
    }

    await deadLetter(lead.id, 'MetaGraphError: TOKEN_INVALID (http 400, code 190)');
    await check(NOW); // Meta says the token is fine after all
    expect((await getMetaHealth(admin.actor)).connections[0]?.status).toBe('active');
    expect((await OutboxEventModel.findOne({ aggregateId: lead.id }).lean())?.status).toBe(
      'pending',
    );
  });

  it('an unreachable Graph API is not an invalid token', async () => {
    await connect();
    graph.failNext(/debug_token/, () => graphError(2, 503));
    expect(await check(NOW)).toBe(1);
    expect(await MetaConnectionModel.findOne({}).lean()).toMatchObject({
      status: 'active',
      nextTokenCheckAt: new Date(NOW.getTime() + 3_600_000),
    });
  });
});

it('no token or personal data reaches the logs, whatever fails', async () => {
  const { logger } = await import('../../lib/logger');
  const lines: string[] = [];
  const level = logger.level;
  logger.level = 'trace';
  setLogSink((l) => lines.push(l));
  try {
    graph.failNext(/subscribed_apps/, () => graphError(200, 403));
    const c = await connect();
    const lead = fakeLead();
    graph.add(lead);
    await arrive(lead.id);
    graph.failNext(new RegExp(`^${lead.id}$`), () => graphError(190));
    await processLeadgenJob(lead.id).catch((err: unknown) => logger.error({ err }, 'job failed'));
    await MetaConnectionModel.updateOne(
      { _id: c.id },
      { $set: { status: 'active', nextReconcileAt: NOW, nextTokenCheckAt: NOW } },
    );
    graph.failNext(/debug_token/, () => graphError(190));
    graph.failNext(/leadgen_forms/, () => graphError(1, 500));
    await runDueTokenChecks(NOW);
    await runDueReconciliations(NOW);
    await processLeadgenJob(lead.id);
    logger.info(await MetaConnectionModel.findOne({}).select('+accessTokenEnc').lean(), 'row');
  } finally {
    setLogSink(undefined);
    logger.level = level;
  }
  const all = lines.join('\n');
  expect(lines.length).toBeGreaterThan(3);
  expect(all).not.toContain(PAGE_TOKEN);
  expect(all).not.toMatch(/v1\.[\w-]{10}/); // the encrypted form either
  expect(all).not.toMatch(/88017|Graph Person|test-app-secret|appsecret_proof=/);
  expect(await LeadActivityModel.countDocuments({})).toBe(0);
});
