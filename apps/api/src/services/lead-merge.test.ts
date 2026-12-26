import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { auditActions, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import {
  clearLeadData,
  initLeadModels,
  leadInput,
  makeActor,
  nextPhone,
} from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { addActivity } from './lead-activity.service';
import { mergeLeads } from './lead-merge';
import { changeLeadStage } from './lead-stage.service';
import { createLead, listLeads } from './lead.service';

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);

let admin: TestActor;
beforeEach(async () => {
  await clearLeadData();
  admin = await makeActor(['ADMIN']);
});

const make = async (over: Parameters<typeof leadInput>[0] = {}, by: TestActor = admin) => {
  const { lead } = await createLead(by.actor, leadInput(over), meta);
  if (!lead) throw new Error('no lead');
  return lead;
};

describe('mergeLeads', () => {
  it('keeps every activity, every touchpoint and every phone', async () => {
    const owner = await makeActor(['AGENT']);
    const target = await make({
      name: 'Target',
      ownerId: owner.id,
      emails: ['t@example.com'],
      attribution: { campaignId: 'first' },
    });
    const source = await make({
      name: 'Source',
      ownerId: owner.id,
      emails: ['s@example.com'],
      tags: ['from-source'],
      budgetMax: 7_000_000,
      attribution: { campaignId: 'second' },
    });

    for (const lead of [target, source]) {
      await addActivity(owner.actor, lead.id, {
        type: 'call',
        outcome: 'connected',
        durationSeconds: 60,
      });
      await addActivity(owner.actor, lead.id, { type: 'note', summary: `note for ${lead.name}` });
    }
    const merged = await mergeLeads(admin.actor, target.id, source.id, meta);

    expect(merged.id).toBe(target.id);
    expect(merged.emails.sort()).toEqual(['s@example.com', 't@example.com']);
    expect(merged.tags).toEqual(['from-source']);
    expect(merged.budgetMax).toBe(7_000_000);
    expect(merged.name).toBe('Target');
    expect(merged.phones).toHaveLength(2);
    expect(merged.phones.filter((p) => p.primary)).toHaveLength(1);
    expect(merged.primaryPhone).toBe(target.primaryPhone);

    // 2 + 2 activities of the two leads, plus one system note about the merge
    const activities = await LeadActivityModel.find({ leadId: target.id });
    expect(activities).toHaveLength(5);
    expect(activities.filter((a) => String(a.mergedFromLeadId) === source.id)).toHaveLength(2);
    expect(await LeadActivityModel.countDocuments({ leadId: source.id })).toBe(0);

    const attribution = await LeadAttributionModel.findOne({ leadId: target.id });
    expect(attribution?.touchpoints.map((t) => t.campaignId)).toEqual(['first', 'second']);
    expect(attribution?.firstTouch?.campaignId).toBe('first');
    expect(attribution?.lastTouch?.campaignId).toBe('second');

    // The source stays as a record, out of the way
    const old = await LeadModel.findById(source.id);
    expect(old?.mergedInto?.toString()).toBe(target.id);
    expect(old?.primaryPhone).toBeNull();
    expect(await StageHistoryModel.countDocuments({ leadId: source.id })).toBe(1);
    expect((await listLeads(admin.actor, new URLSearchParams())).items.map((l) => l.id)).toEqual([
      target.id,
    ]);
    expect(await auditActions({ action: 'lead.merged' })).toEqual(['lead.merged']);
  });

  it('after a merge the freed phone creates a duplicate of the survivor, not a third lead', async () => {
    const phone = nextPhone();
    const target = await make();
    const source = await make({ phones: [phone] });
    await mergeLeads(admin.actor, target.id, source.id, meta);
    const again = await createLead(admin.actor, leadInput({ phones: [phone] }), meta);
    expect(again.duplicate).toBe(true);
    expect(again.lead?.id).toBe(target.id);
  });

  it('first contact is the earlier one, last activity the later one, and the newer consent wins', async () => {
    const target = await make();
    const source = await make({ consent: { marketing: true, source: 'later_form' } });
    await LeadModel.updateOne(
      { _id: target.id },
      {
        $set: {
          firstContactedAt: new Date('2026-03-01'),
          lastActivityAt: new Date('2026-03-05'),
          'consent.timestamp': new Date('2026-01-01'),
        },
      },
    );
    await LeadModel.updateOne(
      { _id: source.id },
      {
        $set: { firstContactedAt: new Date('2026-02-01'), lastActivityAt: new Date('2026-04-01') },
      },
    );
    const merged = await mergeLeads(admin.actor, target.id, source.id, meta);
    expect(merged.firstContactedAt).toBe('2026-02-01T00:00:00.000Z');
    expect(merged.lastActivityAt).toBe('2026-04-01T00:00:00.000Z');
    expect(merged.consent).toMatchObject({ marketing: true, source: 'later_form' });
  });

  it('an unassigned survivor takes the source owner', async () => {
    const owner = await makeActor(['AGENT']);
    const target = await make({ autoAssign: false });
    const source = await make({ ownerId: owner.id });
    expect((await mergeLeads(admin.actor, target.id, source.id, meta)).ownerId).toBe(owner.id);
  });

  it('refuses itself, an already merged lead, missing leads, and people without lead:assign', async () => {
    const a = await make();
    const b = await make();
    const c = await make();
    expect(await codeOf(() => mergeLeads(admin.actor, a.id, a.id, meta))).toBe('VALIDATION_FAILED');
    expect(
      await codeOf(() => mergeLeads(admin.actor, a.id, String(new Types.ObjectId()), meta)),
    ).toBe('NOT_FOUND');
    await mergeLeads(admin.actor, a.id, b.id, meta);
    expect(await codeOf(() => mergeLeads(admin.actor, c.id, b.id, meta))).toBe('LEAD_MERGED');
    expect(await codeOf(() => mergeLeads(admin.actor, b.id, c.id, meta))).toBe('LEAD_MERGED');
    const agent = await makeActor(['AGENT']);
    expect(await codeOf(() => mergeLeads(agent.actor, a.id, c.id, meta))).toBe('FORBIDDEN');
  });

  it('a manager cannot merge leads of another team', async () => {
    const teamA = new Types.ObjectId();
    const manager = await makeActor(['SALES_MANAGER'], teamA);
    const mine = await makeActor(['AGENT'], teamA);
    const theirs = await makeActor(['AGENT'], new Types.ObjectId());
    const a = await make({ ownerId: mine.id });
    const b = await make({ ownerId: mine.id });
    const x = await make({ ownerId: theirs.id });
    expect(await codeOf(() => mergeLeads(manager.actor, a.id, x.id, meta))).toBe('NOT_FOUND');
    expect(await codeOf(() => mergeLeads(manager.actor, a.id, b.id, meta))).toBe('OK');
  });

  it('race: merging one source into two targets at once, exactly one wins and nothing is lost', async () => {
    const t1 = await make();
    const t2 = await make();
    const source = await make();
    await addActivity(admin.actor, source.id, { type: 'note', summary: 'important' });
    const results = await Promise.allSettled([
      mergeLeads(admin.actor, t1.id, source.id, meta),
      mergeLeads(admin.actor, t2.id, source.id, meta),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const winner = (await LeadModel.findById(source.id))?.mergedInto?.toString();
    expect([t1.id, t2.id]).toContain(winner);
    expect(await LeadActivityModel.countDocuments({ leadId: winner, summary: 'important' })).toBe(
      1,
    );
  });

  it('merging after a stage change keeps both stage histories', async () => {
    const owner = await makeActor(['AGENT']);
    const target = await make({ ownerId: owner.id });
    const source = await make({ ownerId: owner.id });
    await changeLeadStage(owner.actor, source.id, { stage: 'contacted' }, meta);
    await mergeLeads(admin.actor, target.id, source.id, meta);
    expect(await StageHistoryModel.countDocuments({ leadId: source.id })).toBe(2);
    expect((await LeadModel.findById(target.id))?.stage).toBe('new');
  });
});
