import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AssignExistingBodySchema,
  LeadFormBodySchema,
  LeadImportBodySchema,
  SourceRuleBodySchema,
  UpdateSourceRuleBodySchema,
  guessLeadMapping,
} from '@re-crm/shared';
import type { LeadStage, SourceRuleInput, TouchInput } from '@re-crm/shared';
import { AssignmentConfigModel } from '../models/lead-config.model';
import { AssignmentRuleModel } from '../models/assignment-rule.model';
import { AuditLogModel } from '../models/audit-log.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadFormModel } from '../models/lead-form.model';
import { LeadModel } from '../models/lead.model';
import { NotificationModel } from '../models/notification.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { UserModel } from '../models/user.model';
import { WebhookEventModel } from '../models/webhook-event.model';
import { meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import {
  APP_ID,
  FORM_ID,
  FakeGraph,
  PAGE_ID,
  PAGE_TOKEN,
  fakeLead,
  notification,
  setMetaEnv,
} from '../test/fake-graph';
import type { FakeLead } from '../test/fake-graph';
import { codeOf } from '../test/inventory-helpers';
import {
  clearLeadData,
  initLeadModels,
  insertLead,
  leadInput,
  makeActor,
  nextPhone,
} from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { decideOwner } from './assignment-engine';
import { autoAssignLead } from './lead-assign.service';
import { createLeadForm } from './lead-form.service';
import { importLeads } from './lead-import.service';
import { createLead, getLead, listLeads } from './lead.service';
import { connectPage } from './meta/connection.service';
import { parseNotification, processLeadgenJob, receiveLeadgen } from './meta/leadgen.service';
import { listNotifications, markNotificationsRead } from './notification.service';
import { submitPublicLead } from './public-lead.service';
import {
  agentSourceReport,
  assignExistingLeads,
  listUnmatchedSources,
} from './source-report.service';
import {
  createSourceRule,
  deleteSourceRule,
  listKnownSources,
  listSourceRules,
  updateSourceRule,
} from './source-rule.service';
import { setLeave } from './user.service';

const AD = '3300000000000001';
const ADSET = '4400000000000001';
const CAMPAIGN = '2200000000000001';
const ALL: TouchInput = { adId: AD, adsetId: ADSET, campaignId: CAMPAIGN, formId: FORM_ID };
const params = (q = '') => new URLSearchParams(q);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

let graph: FakeGraph;
let team: Types.ObjectId;
let admin: TestActor;
let manager: TestActor;
/** The one agent the generic rules can choose, unless a test adds more. */
let generic: TestActor;

const agent = (teamId: Types.ObjectId | null = team) => makeActor(['AGENT'], teamId);
/** An agent the generic round robin never picks, so a rule must be the reason they get a lead. */
const useOnlyGeneric = () =>
  AssignmentConfigModel.create({
    key: 'default',
    enabled: true,
    defaultStrategy: 'manual',
    rules: [
      {
        id: 'generic-1',
        name: 'Everyone',
        enabled: true,
        strategy: 'round_robin',
        match: {},
        agentIds: [generic.id],
        teamId: null,
        maxOpenLeads: null,
      },
    ],
  });
const rule = (over: Partial<SourceRuleInput> & { agentId: string }, by = admin) =>
  createSourceRule(
    by.actor,
    SourceRuleBodySchema.parse({ matchType: 'AD', metaId: AD, fallback: 'UNASSIGNED', ...over }),
    meta,
  );
const patch = (id: string, body: unknown, by = admin) =>
  updateSourceRule(by.actor, id, UpdateSourceRuleBodySchema.parse(body), meta);
const ownerFor = async (touch: TouchInput = ALL) => {
  const d = await decideOwner({ source: 'meta_lead_ad', projectInterestIds: [] }, touch);
  return d?.ownerId ? String(d.ownerId) : null;
};

/** A lead through the real webhook path. */
async function viaWebhook(over: Partial<FakeLead> = {}, answers: Record<string, string> = {}) {
  const lead = fakeLead(over, answers);
  graph.add(lead);
  await receiveLeadgen(parseNotification(Buffer.from(notification(lead.id))), 'webhook');
  await processLeadgenJob(lead.id);
  return lead;
}
const HEAD =
  'id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,form_name,is_organic,platform,full_name,phone_number';
const MAPPING = guessLeadMapping(HEAD.split(','));
let rowId = 0;
const csvRow = (o: { id?: string; phone?: string; ad?: string } = {}) =>
  `l:${o.id ?? `77${String(++rowId).padStart(8, '0')}`},2026-12-13T23:15:00-08:00,ag:${o.ad ?? AD},Video ad,as:${ADSET},Set,c:${CAMPAIGN},Camp,f:${FORM_ID},Form,false,fb,Csv Person,p:${o.phone ?? nextPhone()}`;
const viaCsv = (rows: string[], over: Record<string, unknown> = {}) =>
  importLeads(
    admin.actor,
    LeadImportBodySchema.parse({
      csv: [HEAD, ...rows].join('\n'),
      mapping: MAPPING,
      fileName: 'f.csv',
      source: 'meta_lead_import',
      ...over,
    }),
    meta,
  );
const autoAudits = () =>
  AuditLogModel.find({ action: 'lead.auto_assigned' }).sort({ _id: 1 }).lean();
const told = (who: TestActor) => NotificationModel.find({ userId: who.oid }).lean();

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
  team = new Types.ObjectId();
  admin = await makeActor(['ADMIN']);
  manager = await makeActor(['SALES_MANAGER'], team);
  generic = await agent();
  await useOnlyGeneric();
});
const connect = () =>
  connectPage(admin.actor, { pageId: PAGE_ID, appId: APP_ID, accessToken: PAGE_TOKEN }, meta);

describe('which rule wins', () => {
  it('AD beats ADSET beats CAMPAIGN beats FORM beats the generic rules, whatever the priority', async () => {
    const [a, b, c, d] = await Promise.all([agent(), agent(), agent(), agent()]);
    const form = await rule({ matchType: 'FORM', metaId: FORM_ID, agentId: d.id, priority: 1 });
    const camp = await rule({
      matchType: 'CAMPAIGN',
      metaId: CAMPAIGN,
      agentId: c.id,
      priority: 2,
    });
    const set = await rule({ matchType: 'ADSET', metaId: ADSET, agentId: b.id, priority: 3 });
    const ad = await rule({ agentId: a.id, priority: 1000 });
    for (const [expected, off] of [
      [a, ad],
      [b, set],
      [c, camp],
      [d, form],
    ] as const) {
      expect(await ownerFor()).toBe(expected.id);
      await patch(off.id, { active: false });
    }
    expect(await ownerFor()).toBe(generic.id);
  });

  it('a lead of another source, or without one, goes to the generic rules', async () => {
    const a = await agent();
    await rule({ agentId: a.id });
    expect(await ownerFor({ adId: '1', campaignId: CAMPAIGN })).toBe(generic.id);
    expect(await ownerFor({})).toBe(generic.id);
    // An id only counts in its own field.
    expect(await ownerFor({ campaignId: AD })).toBe(generic.id);
  });

  it('for one source: lowest priority first, then the oldest; dates and deletion count', async () => {
    const [a, b, c, d] = await Promise.all([agent(), agent(), agent(), agent()]);
    await rule({ agentId: a.id, priority: 5 });
    await rule({ agentId: b.id, priority: 5 });
    expect(await ownerFor()).toBe(a.id);
    await rule({ agentId: c.id, priority: 1, validFrom: inDays(1) });
    await rule({ agentId: c.id, priority: 1, validTo: inDays(-1) });
    expect(await ownerFor()).toBe(a.id);
    const now = await rule({
      agentId: d.id,
      priority: 1,
      validFrom: inDays(-1),
      validTo: inDays(1),
    });
    expect(await ownerFor()).toBe(d.id);
    await deleteSourceRule(admin.actor, now.id, meta);
    expect(await ownerFor()).toBe(a.id);
  });

  it('does nothing while automatic assignment is switched off', async () => {
    await rule({ agentId: (await agent()).id });
    await AssignmentConfigModel.updateOne({}, { $set: { enabled: false } });
    expect(await ownerFor()).toBeNull();
  });

  it('a website form rule comes before the rule stored on the form itself', async () => {
    const [a, own] = await Promise.all([agent(), agent()]);
    const made = await createLeadForm(
      admin.actor,
      LeadFormBodySchema.parse({
        name: 'Landing page',
        consentText: 'I agree to be contacted about this project.',
        allowedOrigins: ['https://www.example.com'],
        fields: [
          { key: 'name', label: 'Name', required: true },
          { key: 'phone', label: 'Phone', required: true },
        ],
        assignment: { strategy: 'round_robin', agentIds: [own.id] },
      }),
      meta,
    );
    const form = await LeadFormModel.findById(made.id).orFail();
    const send = async () => {
      const phone = nextPhone();
      const raw = { name: 'Visitor', phone, consent: true };
      await submitPublicLead(form, { raw, headerKey: null, ip: '203.0.113.1' }, meta);
      const lead = await LeadModel.findOne({ primaryPhone: `+880${phone.slice(1)}` }).lean();
      return String(lead?.ownerId);
    };
    expect(await send()).toBe(own.id);
    await rule({ matchType: 'FORM', metaId: form.formKey, agentId: a.id });
    expect(await send()).toBe(a.id);
  });
});

describe('the webhook and a file decide alike', () => {
  it('same rule, same owner, same audit entry and a notification for each new lead', async () => {
    await connect();
    const a = await agent();
    const r = await rule({ matchType: 'ADSET', metaId: ADSET, agentId: a.id });
    await viaWebhook();
    await viaCsv([csvRow()]);
    const leads = await LeadModel.find({}).lean();
    expect(leads.map((l) => l.source).sort()).toEqual(['meta_lead_ad', 'meta_lead_import']);
    for (const l of leads) {
      expect(l).toMatchObject({ ownerId: a.oid, teamId: team });
      expect(l.assignedAt).toBeInstanceOf(Date);
    }
    const audits = await autoAudits();
    expect(audits).toHaveLength(2);
    for (const x of audits)
      expect(x.metadata).toEqual({
        ruleId: r.id,
        via: 'source:ADSET',
        ownerId: a.id,
        matchType: 'ADSET',
        metaId: ADSET,
        fallback: null,
      });
    expect((await told(a)).map((n) => String(n.leadId)).sort()).toEqual(
      leads.map((l) => String(l._id)).sort(),
    );
    expect(await told(manager)).toHaveLength(0);
  });

  it('one file with several sources: every row gets the owner of its own source', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    await rule({ agentId: a.id });
    await rule({ metaId: '555', agentId: b.id });
    const rows = [AD, '555', '999', AD, '999', '555'].map((ad) => csvRow({ ad }));
    await viaCsv(rows);
    const byOwner = async (ad: string) => {
      const from = await LeadAttributionModel.find({ 'firstTouch.adId': ad }).lean();
      const leads = await LeadModel.find({ _id: { $in: from.map((f) => f.leadId) } }).lean();
      return leads.map((l) => String(l.ownerId));
    };
    expect(await byOwner(AD)).toEqual([a.id, a.id]);
    expect(await byOwner('555')).toEqual([b.id, b.id]);
    expect(await byOwner('999')).toEqual([generic.id, generic.id]);
    // Generic assignments name their rule too.
    const viaGeneric = (await autoAudits()).filter((x) => x.metadata?.ownerId === generic.id);
    expect(viaGeneric.map((x) => x.metadata?.ruleId)).toEqual(['generic-1', 'generic-1']);
  });

  it("an owner chosen for the whole file wins, and 'do not assign' is respected", async () => {
    const [a, chosen] = await Promise.all([agent(), agent()]);
    await rule({ agentId: a.id });
    await viaCsv([csvRow()], { ownerId: chosen.id });
    await viaCsv([csvRow()], { autoAssign: false });
    const owners = (await LeadModel.find({}).sort({ _id: 1 }).lean()).map((l) => l.ownerId);
    expect(owners).toEqual([chosen.oid, null]);
    expect(await autoAudits()).toHaveLength(0);
    expect(await told(chosen)).toHaveLength(1);
  });
});

describe('a lead with an owner is never reassigned', () => {
  it('by a second delivery, by a file with the same lead, or by the person coming back', async () => {
    await connect();
    const [a, b] = await Promise.all([agent(), agent()]);
    const r = await rule({ agentId: a.id });
    const phone = `+88018${String(Date.now()).slice(-8)}`;
    const lead = await viaWebhook({}, { phone_number: phone });
    await patch(r.id, { agentId: b.id }); // new leads go to b from now on

    await receiveLeadgen(parseNotification(Buffer.from(notification(lead.id))), 'webhook');
    await WebhookEventModel.updateOne({ leadgenId: lead.id }, { $set: { status: 'received' } });
    await processLeadgenJob(lead.id);
    await viaCsv([csvRow({ id: lead.id, phone })]);
    await viaCsv([csvRow({ phone })]);
    await viaWebhook({}, { phone_number: phone });

    const leads = await LeadModel.find({}).lean();
    expect(leads).toHaveLength(1);
    expect(leads[0]?.ownerId).toEqual(a.oid);
    expect(await autoAudits()).toHaveLength(1);
    expect(await told(a)).toHaveLength(1);
    expect(await told(b)).toHaveLength(0);
  });
});

describe('when the agent cannot take the lead', () => {
  it.each(['deactivated', 'on leave', 'no longer an agent'])(
    '%s: the team shares the leads and the manager is told',
    async (why) => {
      const away = await agent();
      const [x, y] = await Promise.all([agent(), agent()]);
      await agent(new Types.ObjectId()); // another team
      await UserModel.updateOne({ _id: generic.oid }, { $set: { teamId: null } });
      const r = await rule({ agentId: away.id, fallback: 'ROUND_ROBIN' });
      if (why === 'on leave') await setLeave(manager.actor, away.id, { until: inDays(3) }, meta);
      else
        await UserModel.updateOne(
          { _id: away.oid },
          { $set: why === 'deactivated' ? { status: 'inactive' } : { roles: ['VIEWER'] } },
        );
      for (let i = 0; i < 4; i++)
        await createLead(admin.actor, leadInput({ attribution: ALL }), meta);
      const tally = (await LeadModel.find({}).lean()).map((l) => String(l.ownerId)).sort();
      expect(tally).toEqual([x.id, x.id, y.id, y.id].sort());
      const notes = await told(manager);
      expect(notes).toHaveLength(4);
      expect(notes[0]).toMatchObject({
        type: 'lead.rule_fallback',
        ruleId: r.id,
        agentId: away.oid,
        fallback: 'ROUND_ROBIN',
        count: 1,
      });
      expect((await autoAudits())[0]?.metadata).toMatchObject({
        ruleId: r.id,
        fallback: 'ROUND_ROBIN',
      });
      expect(await told(away)).toHaveLength(0);
    },
  );

  it('MANAGER gives it to the manager; UNASSIGNED leaves it waiting; both tell the manager', async () => {
    const away = await agent();
    const r = await rule({ agentId: away.id, fallback: 'MANAGER' });
    await UserModel.updateOne({ _id: away.oid }, { $set: { status: 'inactive' } });
    await createLead(admin.actor, leadInput({ attribution: ALL }), meta);
    expect((await LeadModel.findOne({}).lean())?.ownerId).toEqual(manager.oid);
    await patch(r.id, { fallback: 'UNASSIGNED' }); // editable although the agent left
    const { lead } = await createLead(admin.actor, leadInput({ attribution: ALL }), meta);
    expect(lead).toMatchObject({ ownerId: null, teamId: null, assignedAt: null });
    expect((await told(manager)).map((n) => n.type).sort()).toEqual([
      'lead.assigned',
      'lead.rule_fallback',
      'lead.rule_fallback',
    ]);
    // It does not fall through to the generic rules, and the audit says why.
    expect(await told(generic)).toHaveLength(0);
    expect((await autoAudits()).at(-1)?.metadata).toMatchObject({
      ruleId: r.id,
      ownerId: null,
      fallback: 'UNASSIGNED',
    });
  });

  it('an agent without a team: nobody to share with, so it waits and the admins are told', async () => {
    const away = await agent(null);
    await rule({ agentId: away.id, fallback: 'ROUND_ROBIN' });
    await UserModel.updateOne({ _id: away.oid }, { $set: { status: 'inactive' } });
    expect(await ownerFor()).toBeNull();
    await createLead(manager.actor, leadInput({ attribution: ALL }), meta);
    expect(await told(admin)).toHaveLength(1);
    expect(await told(manager)).toHaveLength(0);
  });

  it('a whole file tells the manager once, with the number of leads', async () => {
    const away = await agent();
    await rule({ agentId: away.id, fallback: 'UNASSIGNED' });
    await UserModel.updateOne({ _id: away.oid }, { $set: { status: 'inactive' } });
    await viaCsv([csvRow(), csvRow(), csvRow()]);
    expect(await told(manager)).toMatchObject([{ count: 3, leadId: null }]);
  });

  it('comes back by itself when the leave ends; generic rules skip people on leave too', async () => {
    const a = await agent();
    await rule({ agentId: a.id });
    await setLeave(admin.actor, a.id, { until: inDays(1) }, meta);
    expect(await ownerFor()).toBeNull();
    await UserModel.updateOne({ _id: a.oid }, { $set: { onLeaveUntil: new Date(Date.now() - 1) } });
    expect(await ownerFor()).toBe(a.id);
    await setLeave(admin.actor, generic.id, { until: inDays(1) }, meta);
    expect(await ownerFor({})).toBeNull();
    await setLeave(admin.actor, generic.id, { until: null }, meta);
    expect(await ownerFor({})).toBe(generic.id);
  });
});

describe('many leads at the same moment', () => {
  const together = (n: number) =>
    Promise.all(
      Array.from({ length: n }, () =>
        createLead(admin.actor, leadInput({ attribution: ALL }), meta),
      ),
    );

  it('all go to the agent of the rule, each with one audit entry and one notification', async () => {
    const a = await agent();
    await rule({ agentId: a.id });
    await together(20);
    expect(await LeadModel.countDocuments({ ownerId: a.oid })).toBe(20);
    expect(await autoAudits()).toHaveLength(20);
    expect(await told(a)).toHaveLength(20);
  });

  it('a round-robin fallback stays even', async () => {
    const away = await agent();
    const others = [generic, await agent(), await agent()];
    await rule({ agentId: away.id, fallback: 'ROUND_ROBIN' });
    await UserModel.updateOne({ _id: away.oid }, { $set: { status: 'inactive' } });
    await together(12);
    for (const o of others) expect(await LeadModel.countDocuments({ ownerId: o.oid })).toBe(4);
  });
});

describe('managing rules', () => {
  it('only ADMIN and SALES_MANAGER may see or change anything', async () => {
    const a = await agent();
    const r = await rule({ agentId: a.id });
    const existing = AssignExistingBodySchema.parse({ matchType: 'AD', metaId: AD, agentId: a.id });
    for (const role of ['AGENT', 'MARKETING', 'PARTNER', 'VIEWER'] as const) {
      const who = await makeActor([role], team);
      for (const call of [
        () => listSourceRules(who.actor, params()),
        () => rule({ agentId: a.id }, who),
        () => patch(r.id, { active: false }, who),
        () => deleteSourceRule(who.actor, r.id, meta),
        () => listKnownSources(who.actor, 'AD'),
        () => listUnmatchedSources(who.actor, params()),
        () => assignExistingLeads(who.actor, existing, meta),
        () => setLeave(who.actor, a.id, { until: null }, meta),
      ])
        expect(await codeOf(call), role).toBe('FORBIDDEN');
    }
    expect(await AssignmentRuleModel.countDocuments({ active: true })).toBe(1);
  });

  it('a manager works inside their own team', async () => {
    const mine = await agent();
    const other = await agent(new Types.ObjectId());
    const r = await rule({ agentId: mine.id }, manager);
    expect(r).toMatchObject({ canEdit: true, agentState: 'available' });
    expect(await codeOf(() => rule({ agentId: other.id }, manager))).toBe('INVALID_ASSIGNEE');
    expect(await codeOf(() => patch(r.id, { agentId: other.id }, manager))).toBe(
      'INVALID_ASSIGNEE',
    );
    const theirs = await rule({ metaId: '555', agentId: other.id });
    expect(await codeOf(() => patch(theirs.id, { active: false }, manager))).toBe('FORBIDDEN');
    expect(await codeOf(() => deleteSourceRule(manager.actor, theirs.id, meta))).toBe('FORBIDDEN');
    // They see that the source is taken, not by whom.
    const list = await listSourceRules(manager.actor, params('filter[matchType]=AD'));
    expect(list.items.find((x) => x.id === theirs.id)).toMatchObject({
      canEdit: false,
      agentName: null,
      agentState: null,
    });
    const past = { until: inDays(-1) };
    expect(await codeOf(() => setLeave(manager.actor, mine.id, past, meta))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await codeOf(() => setLeave(manager.actor, other.id, { until: null }, meta))).toBe(
      'NOT_FOUND',
    );
  });

  it('writes an audit entry for create, change and delete', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    const r = await rule({ agentId: a.id });
    await patch(r.id, { agentId: b.id });
    await patch(r.id, { active: false });
    await deleteSourceRule(manager.actor, r.id, meta);
    const log = await AuditLogModel.find({ targetType: 'assignment_rule' }).sort({ _id: 1 }).lean();
    expect(log.map((x) => x.action)).toEqual([
      'assignment_rule.created',
      'assignment_rule.updated',
      'assignment_rule.updated',
      'assignment_rule.deleted',
    ]);
    expect(log.every((x) => x.targetId === r.id)).toBe(true);
    expect(log[1]?.metadata).toMatchObject({ fromAgentId: a.id, agentId: b.id });
    expect(log[2]?.metadata).toMatchObject({ fields: ['active'], active: false });
    expect(log[3]?.actorId).toEqual(manager.oid);
    expect(await codeOf(() => patch(r.id, { active: true }))).toBe('NOT_FOUND');
    expect(await codeOf(() => deleteSourceRule(admin.actor, r.id, meta))).toBe('NOT_FOUND');
  });

  it('checks the input, and a change against the whole rule', async () => {
    const a = await agent();
    const bad = (over: Record<string, unknown>) =>
      SourceRuleBodySchema.safeParse({
        matchType: 'AD',
        metaId: AD,
        agentId: a.id,
        fallback: 'MANAGER',
        ...over,
      }).success;
    expect(bad({})).toBe(true);
    expect(bad({ metaId: `ag:${AD}` })).toBe(true);
    expect(bad({ metaId: 'summer sale' })).toBe(false);
    expect(bad({ metaId: 'lf_abcdefghijklmnopqrstuv' })).toBe(false); // a website form is no ad
    expect(bad({ matchType: 'FORM', metaId: 'lf_abcdefghijklmnopqrstuv' })).toBe(true);
    expect(bad({ fallback: 'NOBODY' })).toBe(false);
    expect(bad({ validFrom: inDays(2), validTo: inDays(1) })).toBe(false);

    const r = await rule({ agentId: a.id, metaId: `ag:${AD}`, validTo: inDays(5) });
    expect(r.metaId).toBe(AD);
    expect(await codeOf(() => patch(r.id, { validFrom: inDays(6) }))).not.toBeNull();
    // Only what is sent changes.
    const kept = await patch(r.id, { priority: 7 });
    expect(kept).toMatchObject({ priority: 7, fallback: 'UNASSIGNED', validTo: r.validTo });
    expect(await codeOf(() => rule({ agentId: admin.id }))).toBe('INVALID_ASSIGNEE');
  });

  it('two people editing at once: one wins, the other gets a conflict', async () => {
    const r = await rule({ agentId: (await agent()).id });
    const codes = await Promise.all(
      [1, 2, 3, 4].map((priority) =>
        patch(r.id, { priority }).then(
          () => 'ok',
          (e: { code?: string }) => e.code,
        ),
      ),
    );
    expect(codes).toContain('ok');
    for (const c of codes) expect(['ok', 'VERSION_CONFLICT']).toContain(c);
  });

  it('offers the sources that were seen and names a rule after them', async () => {
    const a = await agent();
    await createLead(
      admin.actor,
      leadInput({ attribution: { ...ALL, adName: 'Video ad', campaignName: 'Winter' } }),
      meta,
    );
    expect(await listKnownSources(manager.actor, 'AD')).toEqual([
      { metaId: AD, name: 'Video ad', campaignName: 'Winter' },
    ]);
    expect(await listKnownSources(manager.actor, 'CAMPAIGN')).toEqual([
      { metaId: CAMPAIGN, name: 'Winter', campaignName: null },
    ]);
    expect((await listKnownSources(manager.actor, 'FORM')).map((s) => s.metaId)).toEqual([FORM_ID]);
    const r = await rule({ agentId: a.id });
    expect(r.metaName).toBe('Video ad');
    const moved = await patch(r.id, { matchType: 'CAMPAIGN', metaId: CAMPAIGN });
    expect(moved.metaName).toBe('Winter');
    expect((await rule({ metaId: '555', agentId: a.id })).metaName).toBeNull();
  });
});

/** A lead placed directly, for the reports. */
async function seed(
  touch: TouchInput | null,
  over: Parameters<typeof insertLead>[0] = {},
  stages: LeadStage[] = [],
) {
  const lead = await insertLead(over);
  if (touch)
    await LeadAttributionModel.updateOne(
      { leadId: lead._id },
      { $set: { firstTouch: { ...touch, at: new Date(), source: 'meta_lead_ad' } } },
    );
  await StageHistoryModel.insertMany(
    stages.map((to) => ({ leadId: lead._id, from: null, to, actorId: null, at: new Date() })),
  );
  return lead;
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe('sources without a rule', () => {
  it('lists what no live rule covers at any level, with correct counts', async () => {
    const a = await agent();
    await seed({ adId: '1', campaignId: '10', adName: 'Old name' }, { createdAt: daysAgo(3) });
    await seed({ adId: '1', campaignId: '10', adName: 'New name' }, { ownerId: a.oid });
    await seed({ adId: '2', campaignId: '20' }); // covered by its campaign
    await seed({ adId: '3', formId: '30' }); // covered by its form
    await seed({ adId: '4' }); // its rule is switched off
    await seed({ formId: '40', formName: 'Organic form' });
    await seed({ adId: '5' }, { createdAt: daysAgo(60) }); // too old
    await seed(null);
    await seed({ utmSource: 'facebook' });
    await rule({ matchType: 'CAMPAIGN', metaId: '20', agentId: a.id });
    await rule({ matchType: 'FORM', metaId: '30', agentId: a.id });
    await rule({ metaId: '4', agentId: a.id, active: false });
    await rule({ metaId: '4', agentId: a.id, validTo: inDays(-1) });

    const report = await listUnmatchedSources(admin.actor, params());
    expect(report.total).toBe(3);
    expect(report.items[0]).toMatchObject({
      matchType: 'AD',
      metaId: '1',
      name: 'New name',
      leads: 2,
      unassigned: 1,
    });
    expect(report.items.map((i) => `${i.matchType}:${i.metaId}`).sort()).toEqual([
      'AD:1',
      'AD:4',
      'FORM:40',
    ]);
    expect((await listUnmatchedSources(admin.actor, params('days=90'))).total).toBe(4);
    const page = await listUnmatchedSources(admin.actor, params('pageSize=2&page=2&sort=-leads'));
    expect(page).toMatchObject({ total: 3, totalPages: 2, items: [{ leads: 1 }] });
    expect(await codeOf(() => listUnmatchedSources(admin.actor, params('sort=ownerId')))).toBe(
      'VALIDATION_FAILED',
    );
    await rule({ metaId: '1', agentId: a.id });
    expect((await listUnmatchedSources(admin.actor, params())).total).toBe(2);
  });

  it('a manager only counts leads they may see', async () => {
    const other = new Types.ObjectId();
    await seed({ adId: '1' }, { ownerId: (await agent(other)).oid, teamId: other });
    await seed({ adId: '1' });
    const [row] = (await listUnmatchedSources(manager.actor, params())).items;
    expect(row).toMatchObject({ leads: 1, unassigned: 1 });
  });
});

describe('assigning the leads that are already waiting', () => {
  it('counts first, then assigns only open, unassigned leads of that source', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    const waiting = [await seed({ adId: '1' }), await seed({ adId: '1' })];
    const owned = await seed({ adId: '1' }, { ownerId: b.oid });
    const lost = await seed({ adId: '1' }, { stage: 'lost' });
    const elsewhere = await seed({ adId: '2' });
    const run = (over = {}) =>
      assignExistingLeads(
        manager.actor,
        AssignExistingBodySchema.parse({ matchType: 'AD', metaId: '1', agentId: a.id, ...over }),
        meta,
      );
    expect(await run()).toEqual({ dryRun: true, matched: 2, assigned: 0 });
    expect(await LeadModel.countDocuments({ ownerId: a.oid })).toBe(0);
    expect(await run({ dryRun: false })).toEqual({ dryRun: false, matched: 2, assigned: 2 });
    expect(
      (await LeadModel.find({ ownerId: a.oid }).lean()).map((l) => String(l._id)).sort(),
    ).toEqual(waiting.map((l) => String(l._id)).sort());
    expect((await LeadModel.findById(owned._id))?.ownerId).toEqual(b.oid);
    for (const l of [lost, elsewhere])
      expect((await LeadModel.findById(l._id))?.ownerId).toBeNull();
    expect(await AuditLogModel.countDocuments({ action: 'lead.assigned' })).toBe(2);
    expect(await told(a)).toMatchObject([{ type: 'lead.assigned', count: 2, leadId: null }]);
    expect(await run({ dryRun: false })).toMatchObject({ assigned: 0 });
  });

  it('two people at once never assign a lead twice', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    await Promise.all(Array.from({ length: 10 }, () => seed({ adId: '1' })));
    const results = await Promise.all(
      [a, b].map((x) =>
        assignExistingLeads(
          admin.actor,
          { matchType: 'AD', metaId: '1', agentId: x.id, dryRun: false },
          meta,
        ),
      ),
    );
    expect(results.reduce((n, r) => n + r.assigned, 0)).toBe(10);
    expect(await AuditLogModel.countDocuments({ action: 'lead.assigned' })).toBe(10);
  });

  it('"assign automatically" on an existing lead uses the source rules too', async () => {
    const a = await agent();
    const r = await rule({ metaId: '1', agentId: a.id });
    const lead = await seed({ adId: '1' });
    expect((await autoAssignLead(manager.actor, String(lead._id), meta)).ownerId).toBe(a.id);
    const [log] = await AuditLogModel.find({ action: 'lead.assigned' }).lean();
    expect(log?.metadata).toMatchObject({ via: 'auto', ruleId: r.id });
  });
});

describe('results per agent per source', () => {
  it('counts leads, qualified leads and site visits from the stage history', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    const ad1 = { adId: '1', adName: 'Ad one', campaignId: '10' };
    const own = (x: TestActor) => ({ ownerId: x.oid, teamId: team });
    await seed(ad1, own(a), ['new']);
    await seed(ad1, own(a), ['new', 'qualified', 'lost']); // lost later still counts
    await seed(ad1, own(a), ['qualified', 'site_visit_scheduled', 'site_visit_done']);
    await seed({ ...ad1, adId: '2' }, own(a), ['new', 'qualified', 'site_visit_scheduled']);
    await seed(ad1, own(b));
    await seed(ad1);
    await seed(null, own(a), ['qualified']); // no source: not in this report

    const report = await agentSourceReport(admin.actor, params());
    const row = (agentId: string | null, sourceId: string) =>
      report.items.find((r) => r.agentId === agentId && r.sourceId === sourceId);
    expect(report.total).toBe(4);
    expect(row(a.id, '1')).toMatchObject({
      sourceName: 'Ad one',
      leads: 3,
      qualified: 2,
      siteVisits: 1,
    });
    expect(row(a.id, '2')).toMatchObject({ leads: 1, qualified: 1, siteVisits: 0 });
    expect(row(b.id, '1')).toMatchObject({ leads: 1, qualified: 0, siteVisits: 0 });
    expect(row(null, '1')).toMatchObject({ leads: 1, agentName: null });
    const byCampaign = await agentSourceReport(admin.actor, params('by=CAMPAIGN&days=7'));
    expect(byCampaign.items[0]).toMatchObject({ agentId: a.id, sourceId: '10', leads: 4 });
  });

  it('a manager sees their team; an agent has no report', async () => {
    const other = new Types.ObjectId();
    const a = await agent();
    await seed({ adId: '1' }, { ownerId: a.oid, teamId: team });
    await seed({ adId: '1' }, { ownerId: (await agent(other)).oid, teamId: other });
    expect((await agentSourceReport(manager.actor, params())).items.map((r) => r.agentId)).toEqual([
      a.id,
    ]);
    expect(await codeOf(() => agentSourceReport(a.actor, params()))).toBe('FORBIDDEN');
  });
});

describe('agent A never reads what belongs to agent B', () => {
  it('neither the lead, nor the list, nor the notification', async () => {
    const [a, b] = await Promise.all([agent(), agent()]);
    await rule({ metaId: '1', agentId: a.id });
    await rule({ metaId: '2', agentId: b.id });
    const make = async (adId: string) =>
      (await createLead(admin.actor, leadInput({ attribution: { adId } }), meta)).lead!.id;
    const ofA = await make('1');
    const ofB = await make('2');
    expect((await listLeads(a.actor, params())).items.map((l) => l.id)).toEqual([ofA]);
    expect(await codeOf(() => getLead(a.actor, ofB))).toBe('NOT_FOUND');
    expect((await getLead(b.actor, ofB)).lead.id).toBe(ofB);

    const mine = await listNotifications(a.actor, params());
    expect(mine).toMatchObject({ total: 1, unread: 1 });
    expect(mine.items[0]).toMatchObject({ leadId: ofA, leadName: 'Test Lead', read: false });
    const theirs = (await listNotifications(b.actor, params())).items[0]!;
    expect(await markNotificationsRead(a.actor, { ids: [theirs.id] })).toEqual({ read: 0 });
    expect(await markNotificationsRead(a.actor, {})).toEqual({ read: 1 });
    expect((await listNotifications(a.actor, params())).unread).toBe(0);
    expect((await listNotifications(b.actor, params())).unread).toBe(1);

    // Handed to someone else: the old notification no longer names the person.
    await LeadModel.updateOne({ _id: ofA }, { $set: { ownerId: b.oid } });
    expect((await listNotifications(a.actor, params())).items[0]?.leadName).toBeNull();
  });
});
