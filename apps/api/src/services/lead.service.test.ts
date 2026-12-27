import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ASSIGNMENT_CONFIG, UpdateLeadBodySchema } from '@re-crm/shared';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import { OutboxEventModel } from '../models/outbox-event.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { auditActions, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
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
import { updateAssignmentRules } from './assignment.service';
import { createLead, deleteLead, getLead, listLeads, updateLead } from './lead.service';
import { createSavedFilter } from './lead-filter.service';

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);

let admin: TestActor;
let agent: TestActor;
beforeEach(async () => {
  await clearLeadData();
  admin = await makeActor(['ADMIN']);
  agent = await makeActor(['AGENT']);
});

const list = (a: TestActor, query = '') => listLeads(a.actor, new URLSearchParams(query));

describe('createLead', () => {
  it('creates a lead in stage "new" with history, attribution, audit and an outbox-safe event', async () => {
    const input = leadInput({
      name: 'Karim Uddin',
      phones: ['01718-293-847'],
      source: 'website',
      attribution: { utmSource: 'google', landingPage: 'https://x.com/p' },
      consent: { marketing: true, source: 'website_checkbox' },
      tags: ['vip'],
    });
    const { lead, duplicate } = await createLead(admin.actor, input, meta);
    expect(duplicate).toBe(false);
    expect(lead).toMatchObject({
      name: 'Karim Uddin',
      stage: 'new',
      primaryPhone: '+8801718293847',
      source: 'website',
      tags: ['vip'],
      score: 0,
      phoneVerified: false,
      createdBy: admin.id,
      consent: { marketing: true, whatsapp: false, source: 'website_checkbox' },
    });
    expect(lead?.consent.timestamp).not.toBeNull();

    const id = new Types.ObjectId(lead?.id);
    const attribution = await LeadAttributionModel.findOne({ leadId: id });
    expect(attribution?.firstTouch?.utmSource).toBe('google');
    expect(attribution?.lastTouch?.landingPage).toBe('https://x.com/p');
    expect(attribution?.touchpoints).toHaveLength(1);
    const history = await StageHistoryModel.find({ leadId: id });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: null, to: 'new' });
    expect(await auditActions({ targetId: lead?.id })).toEqual([
      'lead.created',
      'lead.auto_assigned',
    ]);
  });

  it('stores phones normalized, one primary, with a suspicious flag', async () => {
    const { lead } = await createLead(
      admin.actor,
      leadInput({
        phones: [{ number: '01711111111' }, { number: '+8801819876203', primary: true }],
      }),
      meta,
    );
    expect(lead?.primaryPhone).toBe('+8801819876203');
    expect(lead?.phones.map((p) => [p.e164, p.primary, p.suspicious])).toEqual([
      ['+8801711111111', false, true],
      ['+8801819876203', true, false],
    ]);
  });

  it('needs lead:create (MARKETING and VIEWER cannot)', async () => {
    for (const role of ['MARKETING', 'VIEWER'] as const) {
      const a = await makeActor([role]);
      expect(await codeOf(() => createLead(a.actor, leadInput(), meta))).toBe('FORBIDDEN');
    }
  });

  it('an agent keeps the lead they enter, and only a manager can name another owner', async () => {
    const { lead } = await createLead(agent.actor, leadInput(), meta);
    expect(lead?.ownerId).toBe(agent.id);
    expect(lead?.assignedAt).not.toBeNull();

    const other = await makeActor(['AGENT']);
    expect(
      await codeOf(() => createLead(agent.actor, leadInput({ ownerId: other.id }), meta)),
    ).toBe('FORBIDDEN');
    const named = await createLead(admin.actor, leadInput({ ownerId: other.id }), meta);
    expect(named.lead?.ownerId).toBe(other.id);
  });

  it('rejects an owner who is inactive, not an agent, or in another team', async () => {
    const viewer = await makeActor(['VIEWER']);
    expect(
      await codeOf(() => createLead(admin.actor, leadInput({ ownerId: viewer.id }), meta)),
    ).toBe('INVALID_ASSIGNEE');
    expect(
      await codeOf(() =>
        createLead(admin.actor, leadInput({ ownerId: String(new Types.ObjectId()) }), meta),
      ),
    ).toBe('INVALID_ASSIGNEE');
    const teamA = new Types.ObjectId();
    const manager = await makeActor(['SALES_MANAGER'], teamA);
    const outsider = await makeActor(['AGENT'], new Types.ObjectId());
    expect(
      await codeOf(() => createLead(manager.actor, leadInput({ ownerId: outsider.id }), meta)),
    ).toBe('INVALID_ASSIGNEE');
  });

  it('auto-assigns through the assignment rules, and leaves the lead unassigned when off', async () => {
    const a = await makeActor(['AGENT']);
    const b = await makeActor(['AGENT']);
    const owners = new Set<string>();
    for (let i = 0; i < 4; i += 1) {
      const { lead } = await createLead(admin.actor, leadInput(), meta);
      owners.add(lead?.ownerId ?? 'none');
    }
    expect(owners).toEqual(new Set([a.id, b.id, agent.id].filter((id) => owners.has(id))));
    expect(owners.has('none')).toBe(false);

    const skipped = await createLead(admin.actor, leadInput({ autoAssign: false }), meta);
    expect(skipped.lead?.ownerId).toBeNull();

    await updateAssignmentRules(
      admin.actor,
      { ...DEFAULT_ASSIGNMENT_CONFIG, enabled: false },
      meta,
    );
    const off = await createLead(admin.actor, leadInput(), meta);
    expect(off.lead?.ownerId).toBeNull();
  });

  it('writes lead.created to the outbox only for consented Meta leads', async () => {
    await createLead(
      admin.actor,
      leadInput({ source: 'website', consent: { marketing: true } }),
      meta,
    );
    expect(await OutboxEventModel.countDocuments({})).toBe(0);
    await createLead(
      admin.actor,
      leadInput({ source: 'meta_lead_ad', consent: { marketing: false } }),
      meta,
    );
    expect(await OutboxEventModel.countDocuments({})).toBe(0);
    const { lead } = await createLead(
      admin.actor,
      leadInput({ source: 'meta_lead_ad', consent: { marketing: true } }),
      meta,
    );
    const rows = await OutboxEventModel.find({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'lead.created',
      destination: 'meta_capi',
      aggregateId: lead?.id,
    });
    expect(JSON.stringify(rows[0]?.payload)).not.toMatch(/\+880|@/);
  });
});

describe('deduplication', () => {
  it('merges a repeat phone into the existing lead and keeps the history', async () => {
    const phone = nextPhone();
    const first = await createLead(
      admin.actor,
      leadInput({ name: 'First', phones: [phone], emails: ['a@example.com'], tags: ['one'] }),
      meta,
    );
    const again = await createLead(
      admin.actor,
      leadInput({
        name: 'Second Name',
        phones: [`+880${phone.slice(1)}`], // same number, written another way
        emails: ['b@example.com'],
        tags: ['two'],
        source: 'meta_lead_ad',
        attribution: { campaignId: 'c1', fbclid: 'abc' },
        budgetMax: 9_000_000,
        consent: { whatsapp: true },
      }),
      meta,
    );
    expect(again.duplicate).toBe(true);
    expect(again.lead?.id).toBe(first.lead?.id);
    expect(await LeadModel.countDocuments({})).toBe(1);

    const lead = await LeadModel.findById(first.lead?.id);
    expect(lead?.name).toBe('First'); // existing data is never overwritten
    expect(lead?.emails).toEqual(['a@example.com', 'b@example.com']);
    expect(lead?.tags).toEqual(['one', 'two']);
    expect(lead?.budgetMax).toBe(9_000_000);
    expect(lead?.duplicateCount).toBe(1);
    expect(lead?.consent.whatsapp).toBe(true);
    expect(lead?.stage).toBe('new');

    const attribution = await LeadAttributionModel.findOne({ leadId: lead?._id });
    expect(attribution?.touchpoints).toHaveLength(2);
    expect(attribution?.firstTouch?.source).toBe('manual');
    expect(attribution?.lastTouch).toMatchObject({
      source: 'meta_lead_ad',
      campaignId: 'c1',
      fbclid: 'abc',
    });
    const notes = await LeadActivityModel.find({ leadId: lead?._id, system: true });
    expect(notes).toHaveLength(1);
    expect(await auditActions({ targetId: first.lead?.id })).toEqual([
      'lead.created',
      'lead.auto_assigned',
      'lead.duplicate_merged',
    ]);
  });

  it('matches on a secondary phone too, and adds the new numbers', async () => {
    const p1 = nextPhone();
    const p2 = nextPhone();
    const p3 = nextPhone();
    const first = await createLead(admin.actor, leadInput({ phones: [p1, p2] }), meta);
    const again = await createLead(admin.actor, leadInput({ phones: [p3, p2] }), meta);
    expect(again.duplicate).toBe(true);
    const lead = await LeadModel.findById(first.lead?.id);
    expect(lead?.phoneKeys.sort()).toEqual([p1, p2, p3].map((p) => `+880${p.slice(1)}`).sort());
    expect(lead?.primaryPhone).toBe(`+880${p1.slice(1)}`);
  });

  it('does not reveal a lead the caller cannot see, but still merges into it', async () => {
    const phone = nextPhone();
    const owner = await makeActor(['AGENT']);
    const { lead } = await createLead(owner.actor, leadInput({ phones: [phone] }), meta);
    const stranger = await makeActor(['AGENT']);
    const again = await createLead(
      stranger.actor,
      leadInput({ phones: [phone], tags: ['seen'] }),
      meta,
    );
    expect(again).toEqual({ lead: null, duplicate: true });
    expect((await LeadModel.findById(lead?.id))?.tags).toEqual(['seen']);
    expect(await LeadModel.countDocuments({})).toBe(1);
  });

  it('race: many simultaneous creates with one phone make exactly one lead', async () => {
    const phone = nextPhone();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        createLead(
          admin.actor,
          leadInput({ name: `Racer ${i}`, phones: [phone], tags: [`t${i}`] }),
          meta,
        ),
      ),
    );
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(results.filter((r) => r.duplicate)).toHaveLength(11);
    expect(await LeadModel.countDocuments({})).toBe(1);
    const lead = await LeadModel.findOne({});
    expect(lead?.duplicateCount).toBe(11);
    const attribution = await LeadAttributionModel.findOne({ leadId: lead?._id });
    expect(attribution?.touchpoints).toHaveLength(12);
    expect(lead?.tags).toHaveLength(10);
  });

  it('race: different phones in parallel all succeed', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => createLead(admin.actor, leadInput(), meta)),
    );
    expect(results.every((r) => !r.duplicate)).toBe(true);
    expect(await LeadModel.countDocuments({})).toBe(12);
  });

  it('the database itself refuses two live leads with one primary phone', async () => {
    const a = await insertLead({ phone: '01718203040' });
    await expect(insertLead({ phone: '01718203040' })).rejects.toMatchObject({ code: 11000 });
    await a.softDelete();
    await expect(insertLead({ phone: '01718203040' })).resolves.toBeTruthy(); // a deleted lead frees the number
  });

  it('a deleted lead no longer counts as a duplicate', async () => {
    const phone = nextPhone();
    const first = await createLead(admin.actor, leadInput({ phones: [phone] }), meta);
    await deleteLead(admin.actor, first.lead?.id ?? '', meta);
    const again = await createLead(admin.actor, leadInput({ phones: [phone] }), meta);
    expect(again.duplicate).toBe(false);
    expect(again.lead?.id).not.toBe(first.lead?.id);
  });
});

describe('updateLead / deleteLead', () => {
  it('updates profile fields, consent and audits the field names only', async () => {
    const { lead } = await createLead(admin.actor, leadInput(), meta);
    const updated = await updateLead(
      admin.actor,
      lead?.id ?? '',
      {
        name: 'New Name',
        budgetMin: 1_000_000,
        budgetMax: 2_000_000,
        purpose: 'investment',
        tags: ['hot'],
        consent: { whatsapp: true },
        nextFollowUpAt: '2030-01-01T10:00:00.000Z',
      },
      meta,
    );
    expect(updated).toMatchObject({
      name: 'New Name',
      purpose: 'investment',
      tags: ['hot'],
      nextFollowUpAt: '2030-01-01T10:00:00.000Z',
      consent: { whatsapp: true, marketing: false, source: 'manual_update' },
    });
    const log = await (
      await import('../models/audit-log.model')
    ).AuditLogModel.findOne({
      action: 'lead.updated',
    });
    expect((log?.metadata as { fields: string[] }).fields.sort()).toEqual(
      ['name', 'budgetMin', 'budgetMax', 'purpose', 'tags', 'nextFollowUpAt', 'consent'].sort(),
    );
  });

  it('changing phones checks other leads and resets verification of a new primary', async () => {
    const taken = nextPhone();
    await createLead(admin.actor, leadInput({ phones: [taken] }), meta);
    const { lead } = await createLead(admin.actor, leadInput(), meta);
    expect(
      await codeOf(() =>
        updateLead(
          admin.actor,
          lead?.id ?? '',
          UpdateLeadBodySchema.parse({ phones: [taken] }),
          meta,
        ),
      ),
    ).toBe('DUPLICATE_LEAD');
    const fresh = nextPhone();
    const updated = await updateLead(
      admin.actor,
      lead?.id ?? '',
      UpdateLeadBodySchema.parse({ phones: [fresh] }),
      meta,
    );
    expect(updated.primaryPhone).toBe(`+880${fresh.slice(1)}`);
    expect(updated.phoneVerified).toBe(false);
  });

  it('keeps budgets ordered after a partial update', async () => {
    const { lead } = await createLead(
      admin.actor,
      leadInput({ budgetMin: 100, budgetMax: 200 }),
      meta,
    );
    expect(
      await codeOf(() => updateLead(admin.actor, lead?.id ?? '', { budgetMax: 50 }, meta)),
    ).toBe('VALIDATION_FAILED');
  });

  it('permissions: viewers cannot update, only admins delete, deleted leads vanish', async () => {
    const { lead } = await createLead(admin.actor, leadInput(), meta);
    const viewer = await makeActor(['VIEWER']);
    expect(await codeOf(() => updateLead(viewer.actor, lead?.id ?? '', { name: 'x' }, meta))).toBe(
      'FORBIDDEN',
    );
    const manager = await makeActor(['SALES_MANAGER']);
    expect(await codeOf(() => deleteLead(manager.actor, lead?.id ?? '', meta))).toBe('FORBIDDEN');
    await deleteLead(admin.actor, lead?.id ?? '', meta);
    expect(await codeOf(() => getLead(admin.actor, lead?.id ?? ''))).toBe('NOT_FOUND');
    expect((await list(admin)).total).toBe(0);
    expect(await auditActions({ action: 'lead.deleted' })).toEqual(['lead.deleted']);
  });
});

describe('getLead', () => {
  it('returns the lead with attribution, stage history and SLA', async () => {
    const { lead } = await createLead(
      admin.actor,
      leadInput({ attribution: { campaignId: 'c9' } }),
      meta,
    );
    const detail = await getLead(admin.actor, lead?.id ?? '');
    expect(detail.lead.id).toBe(lead?.id);
    expect(detail.attribution?.firstTouch?.campaignId).toBe('c9');
    expect(detail.stageHistory).toHaveLength(1);
    expect(detail.slaDueAt).not.toBeNull(); // "new" has a 15 minute SLA
    expect(detail.slaBreached).toBe(false);
    await LeadModel.updateOne(
      { _id: lead?.id },
      { $set: { stageEnteredAt: new Date(Date.now() - 3_600_000) } },
    );
    expect((await getLead(admin.actor, lead?.id ?? '')).slaBreached).toBe(true);
  });

  it('bad ids and missing leads are 404', async () => {
    expect(await codeOf(() => getLead(admin.actor, 'nope'))).toBe('NOT_FOUND');
    expect(await codeOf(() => getLead(admin.actor, String(new Types.ObjectId())))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('listLeads: filters, search, sort, saved filters', () => {
  beforeEach(async () => {
    await insertLead({
      name: 'Alice Rahman',
      stage: 'new',
      source: 'website',
      tags: ['vip'],
      ownerId: agent.oid,
    });
    await insertLead({
      name: 'Bob Karim',
      stage: 'contacted',
      source: 'partner',
      tags: ['hot'],
      ownerId: agent.oid,
    });
    await insertLead({ name: 'Alina Haque', stage: 'contacted', source: 'website', ownerId: null });
  });

  it('filters by stage, source, tags and owner; rejects unknown filters', async () => {
    expect((await list(admin, 'filter[stage]=contacted')).total).toBe(2);
    expect((await list(admin, 'filter[stage]=new,contacted')).total).toBe(3);
    expect((await list(admin, 'filter[source]=website')).total).toBe(2);
    expect((await list(admin, 'filter[tags]=vip')).total).toBe(1);
    expect((await list(admin, `filter[ownerId]=${agent.id}`)).total).toBe(2);
    expect((await list(admin, 'unassigned=true')).total).toBe(1);
    expect(await codeOf(() => list(admin, 'filter[passwordHash]=x'))).toBe('VALIDATION_FAILED');
    expect(await codeOf(() => list(admin, 'filter[stage]=nope'))).toBe('VALIDATION_FAILED');
    expect(await codeOf(() => list(admin, 'sort=primaryPhone'))).toBe('VALIDATION_FAILED');
  });

  it('searches by name prefix, phone in any format, and email', async () => {
    expect((await list(admin, 'search=ali')).items.map((l) => l.name).sort()).toEqual([
      'Alice Rahman',
      'Alina Haque',
    ]);
    const bob = await LeadModel.findOne({ name: 'Bob Karim' });
    const national = `0${bob?.primaryPhone?.slice(4)}`;
    expect(
      (await list(admin, `search=${encodeURIComponent(national)}`)).items.map((l) => l.name),
    ).toEqual(['Bob Karim']);
    expect((await list(admin, 'search=01712')).total).toBe(0); // looks like a phone but is not a valid one
    await LeadModel.updateOne({ name: 'Bob Karim' }, { $set: { emails: ['bob@example.com'] } });
    expect((await list(admin, 'search=BOB@example.com')).total).toBe(1);
    expect((await list(admin, 'search=.*')).total).toBe(0); // regex characters are literal
  });

  it('sorts and paginates', async () => {
    const page = await list(admin, 'sort=name&pageSize=2&page=2');
    expect(page.items.map((l) => l.name)).toEqual(['Bob Karim']);
    expect(page).toMatchObject({ total: 3, totalPages: 2, page: 2 });
    expect((await list(admin, 'sort=-name&pageSize=1')).items[0]?.name).toBe('Bob Karim');
  });

  it('applies a saved filter, and lets the request override it', async () => {
    const saved = await createSavedFilter(admin.actor, {
      name: 'Contacted website',
      query: 'filter[stage]=contacted&filter[source]=website&sort=name',
    });
    expect((await list(admin, `savedFilterId=${saved.id}`)).items.map((l) => l.name)).toEqual([
      'Alina Haque',
    ]);
    expect(
      (await list(admin, `savedFilterId=${saved.id}&filter[source]=partner`)).items.map(
        (l) => l.name,
      ),
    ).toEqual(['Bob Karim']);
    const other = await makeActor(['ADMIN']);
    expect(await codeOf(() => list(other, `savedFilterId=${saved.id}`))).toBe('NOT_FOUND');
  });

  it('never lists merged leads', async () => {
    const bob = await LeadModel.findOne({ name: 'Bob Karim' });
    await LeadModel.updateOne({ _id: bob?._id }, { $set: { mergedInto: new Types.ObjectId() } });
    expect((await list(admin)).total).toBe(2);
  });
});
