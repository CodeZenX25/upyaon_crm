import { describe, expect, it } from 'vitest';
import {
  AssignExistingBodySchema,
  MarkReadBodySchema,
  SOURCE_MATCH_TYPES,
  SourceRuleBodySchema,
  UnmatchedQuerySchema,
  UpdateSourceRuleBodySchema,
} from './index';

const agentId = '64b0000000000000000000a1';
const body = (over: Record<string, unknown> = {}) =>
  SourceRuleBodySchema.safeParse({
    matchType: 'AD',
    metaId: '120200000000001',
    agentId,
    fallback: 'MANAGER',
    ...over,
  });

describe('source rule body', () => {
  it('lists the match types in evaluation order', () => {
    expect(SOURCE_MATCH_TYPES).toEqual(['AD', 'ADSET', 'CAMPAIGN', 'FORM']);
  });

  it('fills in the defaults', () => {
    expect(body().data).toEqual({
      matchType: 'AD',
      metaId: '120200000000001',
      metaName: null,
      agentId,
      priority: 100,
      active: true,
      fallback: 'MANAGER',
      validFrom: null,
      validTo: null,
    });
  });

  it.each([
    ['AD', 'ag:123', '123'],
    ['CAMPAIGN', ' c:456 ', '456'],
    ['FORM', 'f:789', '789'],
    ['FORM', 'lf_abcdefghijklmnop', 'lf_abcdefghijklmnop'],
  ])('accepts a %s id written as "%s"', (matchType, metaId, clean) => {
    expect(body({ matchType, metaId }).data?.metaId).toBe(clean);
  });

  it.each([
    ['a name instead of an id', { metaId: 'Summer ad' }, 'metaId'],
    ['a website form key for an ad', { metaId: 'lf_abcdefghijklmnop' }, 'metaId'],
    ['an operator object', { metaId: { $ne: null } }, 'metaId'],
    ['no agent', { agentId: '' }, 'agentId'],
    ['priority 0', { priority: 0 }, 'priority'],
    ['an unknown fallback', { fallback: 'ANYONE' }, 'fallback'],
    [
      'an end before the start',
      { validFrom: '2026-12-31T00:00:00.000Z', validTo: '2026-12-01T00:00:00.000Z' },
      'validTo',
    ],
  ])('refuses %s', (_name, over, field) => {
    expect(body(over).error?.issues.map((i) => i.path[0])).toEqual([field]);
  });
});

it('an update changes only what is sent and refuses an empty one', () => {
  expect(UpdateSourceRuleBodySchema.parse({ active: false })).toEqual({ active: false });
  expect(UpdateSourceRuleBodySchema.safeParse({}).success).toBe(false);
});

it('assigning existing leads is a dry run unless it says otherwise', () => {
  const input = { matchType: 'AD', metaId: '1', agentId };
  expect(AssignExistingBodySchema.parse(input).dryRun).toBe(true);
  expect(AssignExistingBodySchema.parse({ ...input, dryRun: false }).dryRun).toBe(false);
});

it('limits the report period and the ids to mark as read', () => {
  expect(UnmatchedQuerySchema.parse({}).days).toBe(30);
  expect(UnmatchedQuerySchema.safeParse({ days: '366' }).success).toBe(false);
  expect(MarkReadBodySchema.parse({})).toEqual({});
  expect(MarkReadBodySchema.safeParse({ ids: [] }).success).toBe(false);
  expect(MarkReadBodySchema.safeParse({ ids: ['x'] }).success).toBe(false);
});
