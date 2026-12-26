import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LeadModel } from '../models/lead.model';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { addActivity, listActivities } from './lead-activity.service';

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);

let agent: TestActor;
let leadId: string;
beforeEach(async () => {
  await clearLeadData();
  agent = await makeActor(['AGENT']);
  leadId = String((await insertLead({ ownerId: agent.oid }))._id);
});

describe('addActivity', () => {
  it('logs a call with outcome and duration, and sets first contact and last activity', async () => {
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const a = await addActivity(agent.actor, leadId, {
      type: 'call',
      direction: 'outbound',
      outcome: 'connected',
      durationSeconds: 185,
      summary: 'Asked about 3-bed flats',
      occurredAt: at,
      nextFollowUpAt: '2030-05-01T09:00:00.000Z',
    });
    expect(a).toMatchObject({
      type: 'call',
      direction: 'outbound',
      outcome: 'connected',
      durationSeconds: 185,
      system: false,
      actorId: agent.id,
      occurredAt: at,
    });
    const lead = await LeadModel.findById(leadId);
    expect(lead?.firstContactedAt?.toISOString()).toBe(at);
    expect(lead?.lastActivityAt?.toISOString()).toBe(at);
    expect(lead?.nextFollowUpAt?.toISOString()).toBe('2030-05-01T09:00:00.000Z');
  });

  it('a note does not count as contact; later activities move lastActivityAt but not firstContactedAt', async () => {
    await addActivity(agent.actor, leadId, {
      type: 'note',
      summary: 'Internal remark',
      occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    expect((await LeadModel.findById(leadId))?.firstContactedAt).toBeNull();
    const first = new Date(Date.now() - 7_200_000).toISOString();
    await addActivity(agent.actor, leadId, {
      type: 'whatsapp',
      outcome: 'sent',
      occurredAt: first,
    });
    const second = new Date(Date.now() - 1_000).toISOString();
    await addActivity(agent.actor, leadId, { type: 'sms', outcome: 'sent', occurredAt: second });
    // an older, back-dated entry does not move lastActivityAt backwards but can move firstContactedAt earlier
    const earlier = new Date(Date.now() - 86_400_000).toISOString();
    await addActivity(agent.actor, leadId, { type: 'email', outcome: 'sent', occurredAt: earlier });
    const lead = await LeadModel.findById(leadId);
    expect(lead?.firstContactedAt?.toISOString()).toBe(earlier);
    expect(lead?.lastActivityAt?.toISOString()).toBe(second);
  });

  it('can clear the follow-up with null, and leaves it alone when not mentioned', async () => {
    await addActivity(agent.actor, leadId, {
      type: 'call',
      nextFollowUpAt: '2030-01-01T00:00:00.000Z',
    });
    await addActivity(agent.actor, leadId, { type: 'call' });
    expect((await LeadModel.findById(leadId))?.nextFollowUpAt).not.toBeNull();
    await addActivity(agent.actor, leadId, { type: 'call', nextFollowUpAt: null });
    expect((await LeadModel.findById(leadId))?.nextFollowUpAt).toBeNull();
  });

  it("refuses the future, other people's leads, read-only roles and merged leads", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      await codeOf(() => addActivity(agent.actor, leadId, { type: 'call', occurredAt: future })),
    ).toBe('VALIDATION_FAILED');
    const stranger = await makeActor(['AGENT']);
    expect(await codeOf(() => addActivity(stranger.actor, leadId, { type: 'call' }))).toBe(
      'NOT_FOUND',
    );
    const viewer = await makeActor(['VIEWER']);
    expect(await codeOf(() => addActivity(viewer.actor, leadId, { type: 'call' }))).toBe(
      'FORBIDDEN',
    );
    await LeadModel.updateOne({ _id: leadId }, { $set: { mergedInto: new Types.ObjectId() } });
    expect(await codeOf(() => addActivity(agent.actor, leadId, { type: 'call' }))).toBe(
      'LEAD_MERGED',
    );
  });
});

describe('listActivities', () => {
  it('lists newest first, filters by type, paginates, and respects scope', async () => {
    for (const [i, type] of (['call', 'note', 'call', 'visit'] as const).entries()) {
      await addActivity(agent.actor, leadId, {
        type,
        occurredAt: new Date(Date.now() - (4 - i) * 60_000).toISOString(),
        ...(type === 'note' ? { summary: 'n' } : {}),
      });
    }
    const all = await listActivities(agent.actor, leadId, new URLSearchParams());
    expect(all.items.map((a) => a.type)).toEqual(['visit', 'call', 'note', 'call']);
    expect(
      (await listActivities(agent.actor, leadId, new URLSearchParams('filter[type]=call'))).total,
    ).toBe(2);
    expect(
      (await listActivities(agent.actor, leadId, new URLSearchParams('pageSize=3&page=2'))).items,
    ).toHaveLength(1);
    expect(
      await codeOf(() =>
        listActivities(agent.actor, leadId, new URLSearchParams('filter[outcome]=x')),
      ),
    ).toBe('VALIDATION_FAILED');
    const stranger = await makeActor(['AGENT']);
    expect(await codeOf(() => listActivities(stranger.actor, leadId, new URLSearchParams()))).toBe(
      'NOT_FOUND',
    );
  });
});
