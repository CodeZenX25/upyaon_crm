import { describe, expect, it } from 'vitest';
import {
  AddActivityBodySchema,
  AssignmentRuleSchema,
  BulkAssignBodySchema,
  ChangeStageBodySchema,
  CreateLeadBodySchema,
  DEFAULT_PIPELINE,
  PhonesInputSchema,
  PipelineConfigSchema,
  UpdateLeadBodySchema,
  checkTransition,
  isOpenStage,
} from './lead';
import { LEAD_STAGES } from './enums';
import type { LeadStage } from './enums';
import type { StageFieldName } from './lead';

const id = (n: number) => String(n).padStart(24, 'a');
const none = () => false;
const all = () => true;

describe('CreateLeadBodySchema', () => {
  const base = { name: '  Karim Uddin ', phones: ['01712845679'] };

  it('normalizes phones, trims, applies defaults', () => {
    const r = CreateLeadBodySchema.parse(base);
    expect(r).toMatchObject({
      name: 'Karim Uddin',
      phones: [{ e164: '+8801712845679', primary: true, suspicious: false }],
      emails: [],
      source: 'manual',
      autoAssign: true,
    });
  });

  it('de-duplicates the same number written two ways and keeps one primary', () => {
    const r = CreateLeadBodySchema.parse({
      ...base,
      phones: ['01712845679', { number: '+8801819876203', primary: true }, '8801712845679'],
    });
    expect(r.phones).toHaveLength(2);
    expect(r.phones.filter((p) => p.primary).map((p) => p.e164)).toEqual(['+8801819876203']);
  });

  it('rejects two primaries, bad numbers (with the index) and an empty list', () => {
    expect(
      PhonesInputSchema.safeParse([
        { number: '01712845679', primary: true },
        { number: '01819876203', primary: true },
      ]).success,
    ).toBe(false);
    const bad = CreateLeadBodySchema.safeParse({ ...base, phones: ['01712845679', 'abc'] });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]?.path).toEqual(['phones', 1]);
    expect(CreateLeadBodySchema.safeParse({ ...base, phones: [] }).success).toBe(false);
    expect(CreateLeadBodySchema.safeParse({ name: 'x' }).success).toBe(false);
  });

  it('lower-cases emails and tags and drops repeats', () => {
    const r = CreateLeadBodySchema.parse({
      ...base,
      emails: ['A@Example.com', 'a@example.com'],
      tags: ['VIP', 'vip', 'Gulshan'],
    });
    expect(r.emails).toEqual(['a@example.com']);
    expect(r.tags).toEqual(['vip', 'gulshan']);
  });

  it('checks budgets, flat size and links', () => {
    expect(CreateLeadBodySchema.safeParse({ ...base, budgetMin: 10, budgetMax: 5 }).success).toBe(
      false,
    );
    expect(CreateLeadBodySchema.safeParse({ ...base, budgetMin: 5, budgetMax: 10 }).success).toBe(
      true,
    );
    expect(CreateLeadBodySchema.safeParse({ ...base, flatSize: 10 }).success).toBe(false);
    expect(
      CreateLeadBodySchema.safeParse({
        ...base,
        attribution: { landingPage: 'javascript:alert(1)' },
      }).success,
    ).toBe(false);
    expect(
      CreateLeadBodySchema.safeParse({
        ...base,
        attribution: { landingPage: 'https://x.com/a?utm=1' },
      }).success,
    ).toBe(true);
  });
});

describe('UpdateLeadBodySchema', () => {
  it('needs at least one field and never accepts stage or owner', () => {
    expect(UpdateLeadBodySchema.safeParse({}).success).toBe(false);
    const r = UpdateLeadBodySchema.parse({ name: 'A', stage: 'sold', ownerId: id(1) });
    expect(r).toEqual({ name: 'A' });
  });
});

describe('BulkAssignBodySchema', () => {
  it('needs exactly one of ownerId or auto', () => {
    expect(BulkAssignBodySchema.safeParse({ leadIds: [id(1)] }).success).toBe(false);
    expect(
      BulkAssignBodySchema.safeParse({ leadIds: [id(1)], ownerId: id(2), auto: true }).success,
    ).toBe(false);
    expect(BulkAssignBodySchema.safeParse({ leadIds: [id(1)], ownerId: id(2) }).success).toBe(true);
    expect(
      BulkAssignBodySchema.safeParse({ leadIds: [id(1), id(1)], auto: true }).data?.leadIds,
    ).toHaveLength(1);
    expect(BulkAssignBodySchema.safeParse({ leadIds: [], auto: true }).success).toBe(false);
  });
});

describe('AddActivityBodySchema', () => {
  it.each([
    [{ type: 'call', outcome: 'connected', durationSeconds: 120 }, true],
    [{ type: 'call', outcome: 'sent' }, false],
    [{ type: 'whatsapp', outcome: 'replied' }, true],
    [{ type: 'whatsapp', durationSeconds: 5 }, false],
    [{ type: 'note', summary: 'Wants a south-facing flat' }, true],
    [{ type: 'note' }, false],
    [{ type: 'note', summary: 'x', outcome: 'sent' }, false],
    [{ type: 'visit', outcome: 'completed', durationSeconds: 3600, projectId: id(3) }, true],
    [{ type: 'call', projectId: id(3) }, false],
    [{ type: 'email', outcome: 'bounced' }, true],
    [{ type: 'sms', outcome: 'failed' }, true],
    [{ type: 'fax' }, false],
    [{ type: 'call', durationSeconds: -1 }, false],
  ])('%j -> valid=%s', (input, valid) => {
    expect(AddActivityBodySchema.safeParse(input).success).toBe(valid);
  });
});

describe('ChangeStageBodySchema', () => {
  it('accepts values for required fields and checks budget order', () => {
    expect(ChangeStageBodySchema.safeParse({ stage: 'lost', lostReason: 'budget' }).success).toBe(
      true,
    );
    expect(ChangeStageBodySchema.safeParse({ stage: 'lost', lostReason: 'because' }).success).toBe(
      false,
    );
    expect(
      ChangeStageBodySchema.safeParse({
        stage: 'qualified',
        fields: { budgetMin: 9, budgetMax: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('default pipeline', () => {
  it('is valid, ordered as specified, and has labels', () => {
    expect(PipelineConfigSchema.safeParse(DEFAULT_PIPELINE).success).toBe(true);
    expect(DEFAULT_PIPELINE.stages.map((s) => s.label)).toEqual([
      'New',
      'Contacted',
      'Qualified',
      'Site Visit Scheduled',
      'Site Visit Done',
      'Negotiation',
      'Booking',
      'Sold',
      'Lost',
      'Nurture',
    ]);
  });

  it('rejects a missing stage, a repeat, an unknown target and a self loop', () => {
    const stages = DEFAULT_PIPELINE.stages;
    expect(PipelineConfigSchema.safeParse({ stages: stages.slice(1) }).success).toBe(false);
    expect(
      PipelineConfigSchema.safeParse({ stages: [...stages.slice(1), stages[1]] }).success,
    ).toBe(false);
    const loop = stages.map((s) => (s.key === 'new' ? { ...s, allowedNext: ['new'] } : s));
    expect(PipelineConfigSchema.safeParse({ stages: loop }).success).toBe(false);
    const unknown = stages.map((s) => (s.key === 'new' ? { ...s, allowedNext: ['gone'] } : s));
    expect(PipelineConfigSchema.safeParse({ stages: unknown }).success).toBe(false);
  });
});

describe('checkTransition: every pair against the default pipeline', () => {
  const EXPECTED: Record<LeadStage, LeadStage[]> = {
    new: ['contacted', 'lost', 'nurture'],
    contacted: ['qualified', 'lost', 'nurture'],
    qualified: ['site_visit_scheduled', 'negotiation', 'lost', 'nurture'],
    site_visit_scheduled: ['site_visit_done', 'qualified', 'lost', 'nurture'],
    site_visit_done: ['negotiation', 'site_visit_scheduled', 'lost', 'nurture'],
    negotiation: ['booking', 'site_visit_scheduled', 'lost', 'nurture'],
    booking: ['sold', 'negotiation', 'lost'],
    sold: [],
    lost: ['contacted', 'nurture'],
    nurture: ['contacted', 'qualified', 'lost'],
  };
  const pairs = LEAD_STAGES.flatMap((from) => LEAD_STAGES.map((to) => [from, to] as const));

  it.each(pairs)('%s -> %s', (from, to) => {
    const r = checkTransition(DEFAULT_PIPELINE, from, to, all);
    if (from === to) expect(r).toMatchObject({ ok: false, reason: 'same_stage' });
    else if (EXPECTED[from].includes(to)) expect(r).toEqual({ ok: true, missing: [] });
    else expect(r).toMatchObject({ ok: false, reason: 'not_allowed' });
  });

  it('reports the required fields that are still empty', () => {
    expect(checkTransition(DEFAULT_PIPELINE, 'contacted', 'qualified', none).missing).toEqual([
      'budgetMax',
      'projectInterestIds',
    ]);
    const has = (f: StageFieldName) => f === 'budgetMax';
    expect(checkTransition(DEFAULT_PIPELINE, 'contacted', 'qualified', has).missing).toEqual([
      'projectInterestIds',
    ]);
    expect(checkTransition(DEFAULT_PIPELINE, 'new', 'contacted', none).missing).toEqual([
      'ownerId',
    ]);
  });

  it('Lost always needs a reason, even if the config forgets to say so', () => {
    const lenient = {
      stages: DEFAULT_PIPELINE.stages.map((s) =>
        s.key === 'lost' ? { ...s, requiredFields: [] } : s,
      ),
    };
    expect(checkTransition(lenient, 'new', 'lost', none).missing).toEqual(['lostReason']);
  });

  it('only new -> lost is allowed from the start with just a reason', () => {
    const has = (f: StageFieldName) => f === 'lostReason';
    expect(checkTransition(DEFAULT_PIPELINE, 'new', 'lost', has).ok).toBe(true);
  });

  it('knows which stages are open', () => {
    expect(isOpenStage('negotiation')).toBe(true);
    expect(isOpenStage('sold')).toBe(false);
    expect(isOpenStage('lost')).toBe(false);
  });
});

describe('AssignmentRuleSchema', () => {
  const rule = { name: 'Gulshan', strategy: 'round_robin' as const };
  it('fills defaults', () => {
    expect(AssignmentRuleSchema.parse(rule)).toMatchObject({
      enabled: true,
      agentIds: [],
      teamId: null,
      maxOpenLeads: null,
      match: {},
    });
  });
  it('by_project needs projects', () => {
    expect(AssignmentRuleSchema.safeParse({ ...rule, strategy: 'by_project' }).success).toBe(false);
    expect(
      AssignmentRuleSchema.safeParse({
        ...rule,
        strategy: 'by_project',
        match: { projectIds: [id(1)] },
      }).success,
    ).toBe(true);
  });
});
