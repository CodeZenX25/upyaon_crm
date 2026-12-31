import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLogModel } from '../../models/audit-log.model';
import { LeadModel } from '../../models/lead.model';
import { MetaFormModel } from '../../models/meta-form.model';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { meta } from '../../test/auth-helpers';
import { closeTestDb, openTestDb } from '../../test/db';
import {
  APP_ID,
  FORM_ID,
  FakeGraph,
  PAGE_ID,
  PAGE_TOKEN,
  fakeLead,
  notification,
  setMetaEnv,
} from '../../test/fake-graph';
import { codeOf } from '../../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../../test/lead-helpers';
import type { TestActor } from '../../test/lead-helpers';
import { updateLead } from '../lead.service';
import { backfillMetaLeads } from './backfill.service';
import { connectPage } from './connection.service';
import { parseNotification, processLeadgenJob, receiveLeadgen } from './leadgen.service';

const WHEN = 'আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?';
const NONE = { marketing: false, whatsapp: false, timestamp: null, source: null };
const SENT = new Date('2026-12-20T10:00:00Z');
let graph: FakeGraph;
let admin: TestActor;

/** Import a lead, then put it back into the shape the old import stored. */
async function oldLead(customFields: Record<string, string>, over: Record<string, unknown> = {}) {
  const lead = fakeLead();
  graph.add(lead);
  await receiveLeadgen(parseNotification(Buffer.from(notification(lead.id))), 'webhook');
  await processLeadgenJob(lead.id);
  await LeadModel.collection.updateOne(
    { metaLeadId: lead.id },
    { $set: { customFields, consent: NONE, ...over }, $unset: { extraAnswers: '' } },
  );
  return (await LeadModel.findOne({ metaLeadId: lead.id }).lean())!._id;
}
const run = (apply: boolean, who = admin) => backfillMetaLeads(who.actor, { apply }, meta);
const audits = () => AuditLogModel.find({ action: 'lead.meta_backfilled' }).lean();
const dump = () => LeadModel.collection.find({}).sort({ _id: 1 }).toArray();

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
  await connectPage(admin.actor, { pageId: PAGE_ID, appId: APP_ID, accessToken: PAGE_TOKEN }, meta);
});

describe('backfillMetaLeads', () => {
  it('a dry run counts every lead, shows five masked examples and writes nothing', async () => {
    for (let i = 0; i < 6; i++)
      await oldLead({ [WHEN]: '৩_মাসের_মধ্যে', other_contact: 'me_x@example.com 01712 345678' });
    const before = await dump();
    const r = await run(false);
    expect(r).toMatchObject({
      applied: false,
      checked: 6,
      changed: 6,
      consentChanged: 6,
      answersChanged: 6,
    });
    expect(r.examples).toHaveLength(5);
    expect(r.examples[0]).toMatchObject({
      consent: { before: 'none recorded' },
      answers: [
        { key: WHEN, before: '৩_মাসের_মধ্যে', after: '৩ মাসের মধ্যে' },
        { label: 'other contact', after: '[email] [number]' },
      ],
      fields: { timeline: 'within_3_months' },
    });
    expect(await dump()).toEqual(before);
    expect(await audits()).toEqual([]);
  });

  it('applies with one audit entry per lead, and a second run changes nothing', async () => {
    const id = await oldLead({ [WHEN]: '৩_মাসের_মধ্যে', 'which_floor?': 'Top_floor' });
    const events = await OutboxEventModel.countDocuments({});
    expect(await run(true)).toMatchObject({ applied: true, changed: 1 });
    expect(await LeadModel.findById(id).lean()).toMatchObject({
      consent: {
        marketing: true,
        whatsapp: false,
        timestamp: SENT,
        source: 'meta_lead_form',
        formId: FORM_ID,
      },
      timeline: 'within_3_months',
      customFields: {},
      extraAnswers: [
        { key: WHEN, rawValue: '৩_মাসের_মধ্যে', value: '৩ মাসের মধ্যে', field: 'timeline' },
        { key: 'which_floor?', label: 'which floor?', value: 'Top floor', field: null },
      ],
    });
    expect(await audits()).toMatchObject([
      {
        targetId: String(id),
        actorId: admin.oid,
        metadata: { consent: true, formId: FORM_ID, answers: 2, fields: ['timeline'] },
      },
    ]);
    // Old leads are not sent to Meta by the repair.
    expect(await OutboxEventModel.countDocuments({})).toBe(events);

    const after = await dump();
    expect(await run(true)).toMatchObject({ checked: 1, changed: 0, examples: [] });
    expect(await dump()).toEqual(after);
    expect(await audits()).toHaveLength(1);
  });

  it('two runs at the same time change each lead once', async () => {
    await oldLead({ a_b: 'c_d' });
    const results = await Promise.all([run(true), run(true)]);
    expect(results[0].changed + results[1].changed).toBe(1);
    expect(await audits()).toHaveLength(1);
  });

  it('never overrides what people recorded', async () => {
    const id = await oldLead({ [WHEN]: '৩_মাসের_মধ্যে', 'budget?': '৫০-৬০_লাখ' });
    await updateLead(
      admin.actor,
      String(id),
      { timeline: 'later', budgetMax: 9_000_000, consent: { marketing: false } },
      meta,
    );
    await run(true);
    expect(await LeadModel.findById(id).lean()).toMatchObject({
      timeline: 'later',
      budgetMin: null,
      budgetMax: 9_000_000,
      consent: { marketing: false, source: 'manual_update' },
    });
  });

  it('follows a confirmed form mapping, also for keys that had to be changed for storage', async () => {
    const id = await oldLead({ q_1: '৬_মাসের_মধ্যে', [WHEN]: '৩_মাসের_মধ্যে' });
    await MetaFormModel.updateOne(
      { formId: FORM_ID },
      { $set: { reviewed: true, mapping: { phone: 'phone_number', timeline: 'q.1' } } },
    );
    await run(true);
    expect((await LeadModel.findById(id).lean())?.timeline).toBe('within_6_months');
  });

  it('leaves other leads and file imports alone', async () => {
    await insertLead({ source: 'website' });
    const file = await insertLead({ source: 'meta_lead_import' });
    await LeadModel.collection.updateOne(
      { _id: file._id },
      { $set: { metaLeadId: '1', importKeys: ['meta:1'], customFields: { a_b: 'c_d' } } },
    );
    const before = await dump();
    expect(await run(true)).toMatchObject({ checked: 0, changed: 0 });
    expect(await dump()).toEqual(before);
  });

  it('is for admins only', async () => {
    const other = await makeActor(['SALES_MANAGER', 'MARKETING']);
    expect(await codeOf(() => run(false, other))).toBe('FORBIDDEN');
  });
});
