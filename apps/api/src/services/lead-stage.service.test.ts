import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PIPELINE, LEAD_STAGES } from '@re-crm/shared';
import type { LeadStage } from '@re-crm/shared';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadModel } from '../models/lead.model';
import { OutboxEventModel } from '../models/outbox-event.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { auditActions, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { codeOf } from '../test/inventory-helpers';
import { clearLeadData, initLeadModels, insertLead, makeActor } from '../test/lead-helpers';
import type { TestActor } from '../test/lead-helpers';
import { updatePipeline } from './pipeline.service';
import { changeLeadStage } from './lead-stage.service';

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

/** A lead with every optional field filled, so only the transition rules decide the outcome. */
async function fullLead(stage: LeadStage, over: Record<string, unknown> = {}) {
  const lead = await insertLead({ stage, ownerId: agent.oid, teamId: null });
  await LeadModel.updateOne(
    { _id: lead._id },
    {
      $set: {
        budgetMin: 1_000_000,
        budgetMax: 5_000_000,
        projectInterestIds: [new Types.ObjectId()],
        nextFollowUpAt: new Date(Date.now() + 86_400_000),
        ...over,
      },
    },
  );
  return String(lead._id);
}

const EXPECTED: Record<LeadStage, LeadStage[]> = Object.fromEntries(
  DEFAULT_PIPELINE.stages.map((s) => [s.key, s.allowedNext]),
) as Record<LeadStage, LeadStage[]>;
const pairs = LEAD_STAGES.flatMap((from) => LEAD_STAGES.map((to) => [from, to] as const));

describe('every transition of the default pipeline (through the service)', () => {
  it.each(pairs)('%s -> %s', async (from, to) => {
    const id = await fullLead(from);
    const run = () =>
      changeLeadStage(
        agent.actor,
        id,
        { stage: to, ...(to === 'lost' ? { lostReason: 'budget' as const } : {}) },
        meta,
      );
    if (EXPECTED[from].includes(to)) {
      const lead = await run();
      expect(lead.stage).toBe(to);
    } else {
      expect(await codeOf(run)).toBe('INVALID_STATE_TRANSITION');
      expect((await LeadModel.findById(id))?.stage).toBe(from);
    }
  });
});

describe('changeLeadStage', () => {
  it('records StageHistory with the time spent, audits, and keeps the lead in sync', async () => {
    const id = await fullLead('new');
    await LeadModel.updateOne(
      { _id: id },
      { $set: { stageEnteredAt: new Date(Date.now() - 60_000) } },
    );
    const lead = await changeLeadStage(
      agent.actor,
      id,
      { stage: 'contacted', note: 'Spoke on phone' },
      meta,
    );
    expect(lead.stage).toBe('contacted');
    const history = await StageHistoryModel.find({ leadId: id });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: 'new', to: 'contacted', note: 'Spoke on phone' });
    expect(history[0]?.durationMs).toBeGreaterThanOrEqual(59_000);
    expect(String(history[0]?.actorId)).toBe(agent.id);
    expect(await auditActions({ targetId: id })).toEqual(['lead.stage_changed']);
  });

  it('Lost needs a lostReason, stores it, clears follow-up, and leaving Lost clears the reason', async () => {
    const id = await fullLead('contacted');
    expect(await codeOf(() => changeLeadStage(agent.actor, id, { stage: 'lost' }, meta))).toBe(
      'STAGE_REQUIREMENTS_NOT_MET',
    );
    const lost = await changeLeadStage(
      agent.actor,
      id,
      { stage: 'lost', lostReason: 'bought_elsewhere' },
      meta,
    );
    expect(lost).toMatchObject({
      stage: 'lost',
      lostReason: 'bought_elsewhere',
      nextFollowUpAt: null,
    });
    expect((await StageHistoryModel.findOne({ leadId: id }))?.lostReason).toBe('bought_elsewhere');
    const back = await changeLeadStage(agent.actor, id, { stage: 'contacted' }, meta);
    expect(back).toMatchObject({ stage: 'contacted', lostReason: null });
  });

  it('a lostReason on a move that is not to Lost is refused', async () => {
    const id = await fullLead('new');
    expect(
      await codeOf(() =>
        changeLeadStage(agent.actor, id, { stage: 'contacted', lostReason: 'budget' }, meta),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('reports every missing required field, and the request can supply them', async () => {
    const id = await fullLead('contacted', { budgetMax: null, projectInterestIds: [] });
    const err = await changeLeadStage(agent.actor, id, { stage: 'qualified' }, meta).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'STAGE_REQUIREMENTS_NOT_MET',
      details: { missing: ['budgetMax', 'projectInterestIds'] },
    });
    const ok = await changeLeadStage(
      agent.actor,
      id,
      {
        stage: 'qualified',
        fields: { budgetMax: 8_000_000, projectInterestIds: [String(new Types.ObjectId())] },
      },
      meta,
    );
    expect(ok).toMatchObject({ stage: 'qualified', budgetMax: 8_000_000 });
    expect(ok.projectInterestIds).toHaveLength(1);
  });

  it('Contacted needs an owner', async () => {
    const lead = await insertLead({ stage: 'new', ownerId: null, createdBy: agent.oid });
    const err = await changeLeadStage(
      agent.actor,
      String(lead._id),
      { stage: 'contacted' },
      meta,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: 'STAGE_REQUIREMENTS_NOT_MET',
      details: { missing: ['ownerId'] },
    });
  });

  it('rejects budgets that end up out of order', async () => {
    const id = await fullLead('contacted');
    expect(
      await codeOf(() =>
        changeLeadStage(
          agent.actor,
          id,
          { stage: 'qualified', fields: { budgetMin: 9_000_000 } },
          meta,
        ),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('error details list where the lead may go instead', async () => {
    const id = await fullLead('new');
    const err = await changeLeadStage(agent.actor, id, { stage: 'sold' }, meta).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      details: { from: 'new', to: 'sold', allowed: ['contacted', 'lost', 'nurture'] },
    });
  });

  it('writes lead.stageChanged to the outbox only for consented Meta leads, without PII', async () => {
    const plain = await fullLead('new');
    await changeLeadStage(agent.actor, plain, { stage: 'contacted' }, meta);
    expect(await OutboxEventModel.countDocuments({})).toBe(0);

    const meta1 = await fullLead('new', { source: 'meta_lead_ad', 'consent.marketing': true });
    await changeLeadStage(agent.actor, meta1, { stage: 'contacted' }, meta);
    const noConsent = await fullLead('new', { source: 'meta_lead_ad', 'consent.marketing': false });
    await changeLeadStage(agent.actor, noConsent, { stage: 'contacted' }, meta);

    const viaClick = await fullLead('new', { 'consent.marketing': true });
    await LeadAttributionModel.updateOne(
      { leadId: viaClick },
      { $set: { lastTouch: { at: new Date(), source: 'website', fbclid: 'x' } } },
    );
    await changeLeadStage(agent.actor, viaClick, { stage: 'contacted' }, meta);

    const rows = await OutboxEventModel.find({}).sort({ createdAt: 1 });
    expect(rows.map((r) => [r.type, r.destination, r.aggregateId])).toEqual([
      ['lead.stageChanged', 'meta_capi', meta1],
      ['lead.stageChanged', 'meta_capi', viaClick],
    ]);
    expect(rows[0]?.payload).toEqual({
      leadId: meta1,
      from: 'new',
      to: 'contacted',
      source: 'meta_lead_ad',
    });
  });

  it('race: three people making the same move at once, exactly one wins', async () => {
    const id = await fullLead('contacted');
    const results = await Promise.allSettled([
      changeLeadStage(agent.actor, id, { stage: 'qualified' }, meta),
      changeLeadStage(admin.actor, id, { stage: 'qualified' }, meta),
      changeLeadStage(agent.actor, id, { stage: 'qualified' }, meta),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await StageHistoryModel.countDocuments({ leadId: id })).toBe(1);
    expect((await LeadModel.findById(id))?.stage).toBe('qualified');
  });

  it('race: different moves decided on the same stage (expectedStage), exactly one wins', async () => {
    const id = await fullLead('contacted');
    const results = await Promise.allSettled([
      changeLeadStage(agent.actor, id, { stage: 'qualified', expectedStage: 'contacted' }, meta),
      changeLeadStage(
        admin.actor,
        id,
        { stage: 'lost', lostReason: 'budget', expectedStage: 'contacted' },
        meta,
      ),
      changeLeadStage(agent.actor, id, { stage: 'nurture', expectedStage: 'contacted' }, meta),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const losers = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(losers.map((r) => (r.reason as { code: string }).code)).toEqual([
      'VERSION_CONFLICT',
      'VERSION_CONFLICT',
    ]);
    expect(await StageHistoryModel.countDocuments({ leadId: id })).toBe(1);
  });

  it('without expectedStage each move is checked against the stage at that moment', async () => {
    const id = await fullLead('contacted');
    await changeLeadStage(agent.actor, id, { stage: 'qualified' }, meta);
    // Lost is a valid move from "qualified" too, so a late "lost" still applies, in order.
    await changeLeadStage(agent.actor, id, { stage: 'lost', lostReason: 'budget' }, meta);
    expect(await StageHistoryModel.countDocuments({ leadId: id })).toBe(2);
    expect(
      await codeOf(() =>
        changeLeadStage(
          agent.actor,
          id,
          { stage: 'lost', lostReason: 'budget', expectedStage: 'qualified' },
          meta,
        ),
      ),
    ).toBe('VERSION_CONFLICT');
  });

  it('permissions and visibility', async () => {
    const id = await fullLead('new');
    const viewer = await makeActor(['VIEWER']);
    const marketing = await makeActor(['MARKETING']);
    expect(
      await codeOf(() => changeLeadStage(viewer.actor, id, { stage: 'contacted' }, meta)),
    ).toBe('FORBIDDEN');
    expect(
      await codeOf(() => changeLeadStage(marketing.actor, id, { stage: 'contacted' }, meta)),
    ).toBe('FORBIDDEN');
    const stranger = await makeActor(['AGENT']);
    expect(
      await codeOf(() => changeLeadStage(stranger.actor, id, { stage: 'contacted' }, meta)),
    ).toBe('NOT_FOUND');
    expect(
      await codeOf(() => changeLeadStage(agent.actor, 'bad-id', { stage: 'contacted' }, meta)),
    ).toBe('NOT_FOUND');
  });

  it('refuses a merged lead', async () => {
    const id = await fullLead('new', { mergedInto: new Types.ObjectId() });
    expect(await codeOf(() => changeLeadStage(agent.actor, id, { stage: 'contacted' }, meta))).toBe(
      'LEAD_MERGED',
    );
  });
});

describe('a customised pipeline', () => {
  it('is used by the stage service: new allowed moves, new required fields', async () => {
    const stages = DEFAULT_PIPELINE.stages.map((s) => {
      if (s.key === 'new') return { ...s, allowedNext: [...s.allowedNext, 'qualified' as const] };
      if (s.key === 'qualified') return { ...s, requiredFields: ['timeline' as const] };
      return s;
    });
    await updatePipeline(admin.actor, { stages }, meta);
    const id = await fullLead('new', { timeline: null });
    expect(await codeOf(() => changeLeadStage(agent.actor, id, { stage: 'qualified' }, meta))).toBe(
      'STAGE_REQUIREMENTS_NOT_MET',
    );
    const lead = await changeLeadStage(
      agent.actor,
      id,
      { stage: 'qualified', fields: { timeline: 'immediate' } },
      meta,
    );
    expect(lead.stage).toBe('qualified');
  });

  it('only settings managers can change it, and Lost keeps needing a reason', async () => {
    expect(await codeOf(() => updatePipeline(agent.actor, DEFAULT_PIPELINE, meta))).toBe(
      'FORBIDDEN',
    );
    const lenient = {
      stages: DEFAULT_PIPELINE.stages.map((s) =>
        s.key === 'lost' ? { ...s, requiredFields: [] } : s,
      ),
    };
    await updatePipeline(admin.actor, lenient, meta);
    const id = await fullLead('new');
    expect(await codeOf(() => changeLeadStage(agent.actor, id, { stage: 'lost' }, meta))).toBe(
      'STAGE_REQUIREMENTS_NOT_MET',
    );
    expect(await auditActions({ action: 'pipeline.updated' })).toEqual(['pipeline.updated']);
  });
});
