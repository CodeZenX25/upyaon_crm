import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  LeadImportBodySchema,
  decodeSpreadsheetText,
  detectHeaderRow,
  guessLeadMapping,
  readLeadTable,
  suggestStage,
} from '@re-crm/shared';
import type { LeadImportInput } from '@re-crm/shared';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadImportBatchModel } from '../models/lead-import-batch.model';
import { LeadImportTemplateModel } from '../models/lead-import-template.model';
import { LeadModel } from '../models/lead.model';
import { OutboxEventModel } from '../models/outbox-event.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import { matchImportTemplate } from './lead-import-template.service';
import { importLeads } from './lead-import.service';
import { deleteLead } from './lead.service';
import { mergeLeads } from './lead-merge';

const fixture = (name: string) =>
  decodeSpreadsheetText(
    readFileSync(new URL(`../../../../packages/shared/fixtures/${name}`, import.meta.url)),
  );

/** What the wizard sends for a file when the person changes nothing. */
function bodyFor(csv: string, over: Partial<LeadImportInput> = {}) {
  const table = readLeadTable(csv);
  const mapping = guessLeadMapping(table[(detectHeaderRow(table) ?? 1) - 1] ?? []);
  return LeadImportBodySchema.parse({ csv, mapping, fileName: 'f.csv', ...over });
}
const metaBody = (csv: string, over: Partial<LeadImportInput> = {}) =>
  bodyFor(csv, {
    source: 'meta_lead_import',
    consent: { marketing: true, source: 'meta_lead_form' },
    ...over,
  });

const HEAD =
  'id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,form_name,is_organic,platform,full_name,phone_number,email';
const metaRow = (id: string, name: string, phone: string, campaign = 'Campaign A') =>
  `l:${id},2026-12-13T23:15:00-08:00,ag:1,Ad,as:2,Set,c:3,${campaign},f:4,Form,false,fb,${name},p:${phone},`;
const metaCsv = (...rows: string[]) => [HEAD, ...rows].join('\n');

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);
beforeEach(clearLeadData);

const admin = async () => (await makeActor(['ADMIN'])).actor;

describe('the Meta export fixture', () => {
  const csv = fixture('meta-leads-export.csv');
  const counts = {
    totalRows: 54,
    created: 50,
    merged: 2,
    enriched: 0,
    skipped: 1,
    invalid: 1,
    invalidPhone: 1,
    failed: 0,
  };

  it('dry run reports the counts and writes nothing', async () => {
    const actor = await admin();
    const r = await importLeads(actor, metaBody(csv, { dryRun: true }), meta);
    expect(r).toMatchObject({ ...counts, status: 'dry_run', batchId: null });
    expect(r.errors.map((e) => [e.row, e.code, e.severity])).toEqual([
      [54, 'INVALID_PHONE', 'error'],
      [55, 'TEST_LEAD', 'skipped'],
    ]);
    for (const model of [
      LeadModel,
      LeadAttributionModel,
      LeadImportBatchModel,
      LeadImportTemplateModel,
      LeadActivityModel,
      StageHistoryModel,
      OutboxEventModel,
    ])
      expect(await model.collection.countDocuments()).toBe(0);
  });

  it('imports leads with Meta dates, ids, attribution, source and consent', async () => {
    const actor = await admin();
    expect(await importLeads(actor, metaBody(csv), meta)).toMatchObject(counts);
    const lead = await LeadModel.findOne({ metaLeadId: '9000000000000001' });
    expect(lead).toMatchObject({
      name: 'Fixture Person 1',
      primaryPhone: '+8801731000137',
      source: 'meta_lead_import',
      sourceDetail: 'Sagufta Booking - Image',
      stage: 'new',
    });
    expect(lead?.consent).toMatchObject({ marketing: true, source: 'meta_lead_form' });
    // 01:15 at -08:00 is 09:15 UTC
    expect((lead as unknown as { createdAt: Date }).createdAt.toISOString()).toBe(
      '2026-12-13T09:15:00.000Z',
    );
    expect(lead?.customFields).toMatchObject({ 'আপনার_বাজেট_কত?': '৫০-৬০ লাখ, কিস্তিতে' });
    const att = await LeadAttributionModel.findOne({ leadId: lead?._id });
    expect(att?.firstTouch).toMatchObject({
      source: 'meta_lead_import',
      campaignId: '2200000000000001',
      campaignName: 'Sagufta Booking - Image',
      adsetId: '4400000000000001',
      adsetName: 'Dhaka 25-55',
      adId: '3300000000000001',
      adName: 'Booking ad 1',
      formId: '5500000000000001',
      formName: 'Booking form Dec 2026',
      platform: 'fb',
      isOrganic: false,
    });
    // imported leads never queue anything for Meta (sending events is a later step)
    expect(await OutboxEventModel.countDocuments({ destination: 'meta_capi' })).toBe(0);
  });

  it('importing the same file again changes nothing', async () => {
    const actor = await admin();
    await importLeads(actor, metaBody(csv), meta);
    const snapshot = async () => ({
      leads: await LeadModel.find().sort({ _id: 1 }).lean(),
      attribution: await LeadAttributionModel.find().sort({ _id: 1 }).lean(),
      activities: await LeadActivityModel.countDocuments(),
    });
    const before = await snapshot();
    const again = await importLeads(actor, metaBody(csv), meta);
    expect(again).toMatchObject({ created: 0, merged: 0, enriched: 0, skipped: 53, invalid: 1 });
    expect(await snapshot()).toEqual(before);
  });

  it('recognises the same Meta ids in a differently shaped export', async () => {
    const actor = await admin();
    await importLeads(actor, metaBody(metaCsv(metaRow('77', 'A', '01712845679'))), meta);
    // no "l:" prefix, another column order, another phone format, one more column
    const other =
      'leads_center_id,full_name,phone_number,created_time,ad_id,adset_id,campaign_id,form_id,extra\n' +
      '77,A,+8801712845679,2026-12-13T23:15:00-08:00,,,,,x';
    expect(await importLeads(actor, metaBody(other), meta)).toMatchObject({
      created: 0,
      skipped: 1,
    });
  });
});

describe('duplicates and enrichment', () => {
  it('handles repeats inside one file: same id skipped, same phone merged', async () => {
    const actor = await admin();
    const csv = metaCsv(
      metaRow('1', 'A', '01712845679'),
      metaRow('1', 'A', '01712845679'),
      metaRow('2', 'A again', '+8801712845679'),
    );
    const r = await importLeads(actor, metaBody(csv), meta);
    expect(r).toMatchObject({ created: 1, merged: 1, skipped: 1 });
    expect(r.errors.map((e) => e.code)).toEqual(['REPEATED_ROW']);
    const lead = await LeadModel.findOne();
    expect(lead).toMatchObject({ metaLeadId: '1', duplicateCount: 1, name: 'A' });
    expect((await LeadAttributionModel.findOne())?.touchpoints).toHaveLength(2);
    // the merged id is remembered too
    expect(await importLeads(actor, metaBody(csv), meta)).toMatchObject({ merged: 0, skipped: 3 });
  });

  it('gives a lead without attribution the ad data, without overwriting anything', async () => {
    const actor = await admin();
    const existing = await insertLead({
      phone: '01712845679',
      name: 'Typed By Hand',
    });
    await LeadModel.updateOne(
      { _id: existing._id },
      { $set: { stage: 'negotiation', emails: ['old@example.com'], locationPreference: 'Uttara' } },
    );
    const touch = { at: new Date('2026-01-01T00:00:00Z'), source: existing.source };
    await LeadAttributionModel.updateOne(
      { leadId: existing._id },
      {
        firstTouch: touch,
        lastTouch: touch,
        touchpoints: [touch],
      },
    );
    const csv = `${HEAD}\n${metaRow('5', 'Name From Meta', '01712845679')}new@example.com`;
    const dry = await importLeads(actor, metaBody(csv, { dryRun: true }), meta);
    expect(dry).toMatchObject({ created: 0, merged: 0, enriched: 1 });
    const r = await importLeads(actor, metaBody(csv, { duplicates: 'skip' }), meta);
    expect(r).toMatchObject({ created: 0, enriched: 1, skipped: 0 });

    const after = await LeadModel.findById(existing._id);
    expect(after).toMatchObject({
      name: 'Typed By Hand',
      source: existing.source,
      stage: 'negotiation',
      locationPreference: 'Uttara',
      metaLeadId: '5',
      duplicateCount: 0,
    });
    expect(after?.emails).toEqual(['old@example.com', 'new@example.com']);
    const att = await LeadAttributionModel.findOne({ leadId: existing._id });
    expect(att?.firstTouch).toMatchObject({
      source: existing.source,
      campaignName: 'Campaign A',
      adId: '1',
    });
    expect(att?.touchpoints.some((t) => t.campaignName === 'Campaign A')).toBe(true);
    expect(await importLeads(actor, metaBody(csv), meta)).toMatchObject({
      enriched: 0,
      skipped: 1,
    });
  });

  it('does not replace attribution a lead already has', async () => {
    const actor = await admin();
    await importLeads(actor, metaBody(metaCsv(metaRow('1', 'A', '01712845679', 'First'))), meta);
    const r = await importLeads(
      actor,
      metaBody(metaCsv(metaRow('2', 'A', '01712845679', 'Second'))),
      meta,
    );
    expect(r).toMatchObject({ merged: 1, enriched: 0 });
    const att = await LeadAttributionModel.findOne();
    expect(att?.firstTouch?.campaignName).toBe('First');
    expect(att?.touchpoints.map((t) => t.campaignName)).toEqual(['First', 'Second']);
    expect((await LeadModel.findOne())?.sourceDetail).toBe('First');
  });

  it('does not bring back a deleted lead, and follows a merged one', async () => {
    const actor = await admin();
    const a = metaCsv(metaRow('1', 'A', '01712845679'));
    const b = metaCsv(metaRow('2', 'B', '01812845672'));
    await importLeads(actor, metaBody(a), meta);
    await importLeads(actor, metaBody(b), meta);
    const [first, second] = await LeadModel.find().sort({ metaLeadId: 1 });
    await mergeLeads(actor, String(first?._id), String(second?._id), meta);
    expect(await importLeads(actor, metaBody(b), meta)).toMatchObject({ created: 0, skipped: 1 });

    await deleteLead(actor, String(first?._id), meta);
    expect(await importLeads(actor, metaBody(a), meta)).toMatchObject({ created: 0, skipped: 1 });
    expect(await LeadModel.countDocuments({ mergedInto: null })).toBe(0);
  });

  it('keeps metaLeadId unique and leaves it absent on other leads', async () => {
    const indexes = await LeadModel.collection.indexes();
    expect(indexes.find((i) => i.key.metaLeadId)).toMatchObject({ unique: true, sparse: true });
    const actor = await admin();
    await importLeads(actor, bodyFor('name,phone\nA,01712845679\nB,01812845672'), meta);
    expect(await LeadModel.collection.countDocuments({ metaLeadId: { $exists: true } })).toBe(0);
  });
});

describe('the Bangla list fixture', () => {
  const csv = fixture('manual-list-bn.csv');
  const statusMap = ['সাইট ভিজিট', 'ফলোআপ'].map((value) => ({
    value,
    stage: suggestStage(value) as 'contacted',
  }));

  it('imports with notes, stages from the status table and both phone numbers', async () => {
    const actor = await admin();
    const r = await importLeads(
      actor,
      bodyFor(csv, { statusMap, consent: { source: 'manual_import' } }),
      meta,
    );
    expect(r).toMatchObject({ created: 6, invalid: 1, invalidPhone: 1, failed: 0 });

    const visit = await LeadModel.findOne({ name: 'রহিম উদ্দিন' });
    expect(visit).toMatchObject({ stage: 'site_visit_scheduled', tags: [] });
    expect(visit?.consent).toMatchObject({
      marketing: false,
      timestamp: null,
      source: 'manual_import',
    });
    expect((await StageHistoryModel.findOne({ leadId: visit?._id }))?.to).toBe(
      'site_visit_scheduled',
    );
    const note = await LeadActivityModel.findOne({ leadId: visit?._id, type: 'note' });
    expect(note).toMatchObject({ summary: 'শুক্রবার সাইট দেখতে আসবেন।', system: false });

    const unmapped = await LeadModel.findOne({ name: 'সালাম মিয়া' });
    expect(unmapped).toMatchObject({ stage: 'new', tags: ['ফোন ধরেনি'] });
    expect(unmapped?.phoneKeys).toEqual(['+8801812100003', '+8801912100003']);
  });

  it('is idempotent although it has no ids', async () => {
    const actor = await admin();
    await importLeads(actor, bodyFor(csv), meta);
    const notes = await LeadActivityModel.countDocuments();
    expect(await importLeads(actor, bodyFor(csv), meta)).toMatchObject({
      created: 0,
      merged: 0,
      skipped: 6,
    });
    expect(await LeadActivityModel.countDocuments()).toBe(notes);
  });
});

describe('saved mapping templates', () => {
  it('saves after a real import and matches the same columns in any order', async () => {
    const actor = await admin();
    const csv = 'Customer,Cell,State\nA,01712845679,hot';
    const mapping = { name: 'Customer', phone: 'Cell', status: 'State' };
    const body = LeadImportBodySchema.parse({
      csv,
      mapping,
      source: 'partner',
      duplicates: 'skip',
      statusMap: [{ value: 'hot', stage: 'qualified' }],
      consent: { marketing: true, source: 'manual_import' },
    });
    expect(await matchImportTemplate(actor, ['Customer', 'Cell', 'State'])).toEqual({
      template: null,
    });
    await importLeads(actor, body, meta);
    const { template } = await matchImportTemplate(actor, ['state', 'CELL', 'customer']);
    expect(template).toMatchObject({
      mapping,
      source: 'partner',
      duplicates: 'skip',
      consentSource: 'manual_import',
      statusMap: [{ value: 'hot', stage: 'qualified' }],
    });
    // whether people consented is never remembered
    expect(template).not.toHaveProperty('consent');
    expect((await matchImportTemplate(actor, ['Other', 'Cell'])).template).toBeNull();
    await importLeads(actor, body, meta);
    expect(await LeadImportTemplateModel.countDocuments()).toBe(1);
  });

  it('is only for people who may import', async () => {
    const { actor } = await makeActor(['AGENT']);
    await expect(matchImportTemplate(actor, ['a'])).rejects.toMatchObject({ status: 403 });
  });
});

describe('hostile values', () => {
  it('stores markup from every column as inert text', async () => {
    const actor = await admin();
    const x = (n: string) => `<img src=x onerror=alert('${n}')>`;
    const header = `${HEAD},${x('header')},status,notes`;
    const row = [
      x('id'),
      x('time'),
      x('adid'),
      x('adname'),
      x('setid'),
      x('setname'),
      x('cid'),
      x('cname'),
      x('fid'),
      x('fname'),
      x('organic'),
      x('platform'),
      x('name'),
      '01712845679',
      x('email'),
      x('extra'),
      x('status'),
      x('note'),
    ];
    const csv = `${header}\n${row.map((v) => `"${v}"`).join(',')}`;
    expect(await importLeads(actor, metaBody(csv), meta)).toMatchObject({ created: 1, failed: 0 });
    const lead = await LeadModel.findOne();
    expect(lead?.name).toBe(x('name'));
    expect(lead?.sourceDetail).toBe(x('cname'));
    expect(Object.values(lead?.customFields ?? {})).toEqual(
      expect.arrayContaining([x('extra'), x('status'), x('email'), x('time'), x('organic')]),
    );
    expect((await LeadActivityModel.findOne({ system: false }))?.summary).toBe(x('note'));
    expect((await LeadAttributionModel.findOne())?.firstTouch).toMatchObject({
      adName: x('adname'),
      campaignName: x('cname'),
      formName: x('fname'),
    });
    // a tag cannot hold markup: the status survives as a cleaned tag plus the raw text above
    for (const tag of lead?.tags ?? []) expect(tag).not.toMatch(/[<>"']/);
  });
});

describe('a 5,000 row Meta export', () => {
  it('imports, then re-imports as a no-op', async () => {
    const actor = await admin();
    const csv = metaCsv(
      ...Array.from({ length: 5000 }, (_, i) =>
        metaRow(String(10_000 + i), `Person ${i}`, `017${String(30_000_000 + i * 7)}`),
      ),
    );
    const r = await importLeads(actor, metaBody(csv), meta);
    expect(r).toMatchObject({ created: 5000, invalid: 0, failed: 0 });
    expect(await LeadModel.countDocuments()).toBe(5000);
    expect(await LeadAttributionModel.countDocuments()).toBe(5000);
    expect(await importLeads(actor, metaBody(csv), meta)).toMatchObject({
      created: 0,
      skipped: 5000,
    });
  }, 120_000);
});
