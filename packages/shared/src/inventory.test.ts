import { describe, expect, it } from 'vitest';
import {
  ChangeUnitStatusBodySchema,
  CreateBlockBodySchema,
  CreateProjectBodySchema,
  CreateUnitBodySchema,
  DEFAULT_HOLD_MINUTES,
  HoldUnitBodySchema,
  UNIT_STATUSES,
  UNIT_TRANSITIONS,
  UpdateProjectBodySchema,
  UpdateUnitBodySchema,
  canTransition,
  hasPermission,
  soldOutPercent,
} from './index';
import type { Role, UnitStatus } from './index';

describe('unit state machine', () => {
  // Every (from, to) pair, written out by hand so a change to the table has to be deliberate.
  const table: Array<[UnitStatus, UnitStatus, boolean]> = [
    ['AVAILABLE', 'AVAILABLE', false],
    ['AVAILABLE', 'HELD', true],
    ['AVAILABLE', 'BOOKED', true],
    ['AVAILABLE', 'SOLD', false],
    ['HELD', 'AVAILABLE', true],
    ['HELD', 'HELD', false],
    ['HELD', 'BOOKED', true],
    ['HELD', 'SOLD', false],
    ['BOOKED', 'AVAILABLE', true],
    ['BOOKED', 'HELD', false],
    ['BOOKED', 'BOOKED', false],
    ['BOOKED', 'SOLD', true],
    ['SOLD', 'AVAILABLE', false],
    ['SOLD', 'HELD', false],
    ['SOLD', 'BOOKED', false],
    ['SOLD', 'SOLD', false],
  ];
  it.each(table)('%s -> %s allowed: %s', (from, to, allowed) => {
    expect(canTransition(from, to)).toBe(allowed);
  });
  it('covers every pair', () => {
    expect(table).toHaveLength(UNIT_STATUSES.length ** 2);
    expect(Object.keys(UNIT_TRANSITIONS).sort()).toEqual([...UNIT_STATUSES].sort());
  });
});

describe('inventory permissions', () => {
  const expected: Record<Role, { read: boolean; manage: boolean; hold: boolean }> = {
    ADMIN: { read: true, manage: true, hold: true },
    MARKETING: { read: true, manage: true, hold: false },
    SALES_MANAGER: { read: true, manage: false, hold: true },
    AGENT: { read: true, manage: false, hold: true },
    PARTNER: { read: true, manage: false, hold: false },
    VIEWER: { read: true, manage: false, hold: false },
  };
  it.each(Object.entries(expected) as Array<[Role, (typeof expected)[Role]]>)('%s', (role, e) => {
    expect(hasPermission([role], 'inventory:read')).toBe(e.read);
    expect(hasPermission([role], 'inventory:manage')).toBe(e.manage);
    expect(hasPermission([role], 'inventory:hold')).toBe(e.hold);
  });
});

describe('soldOutPercent', () => {
  it('is 0 with no units, rounds to one decimal, and counts SOLD only', () => {
    expect(soldOutPercent({ AVAILABLE: 0, HELD: 0, BOOKED: 0, SOLD: 0 })).toBe(0);
    expect(soldOutPercent({ AVAILABLE: 1, HELD: 1, BOOKED: 1, SOLD: 0 })).toBe(0);
    expect(soldOutPercent({ AVAILABLE: 2, HELD: 0, BOOKED: 0, SOLD: 1 })).toBe(33.3);
    expect(soldOutPercent({ AVAILABLE: 0, HELD: 0, BOOKED: 0, SOLD: 7 })).toBe(100);
  });
});

describe('project schemas', () => {
  const valid = {
    name: 'Sky Heights',
    location: { city: 'Dhaka', area: 'Gulshan' },
    type: 'RESIDENTIAL',
  };
  it('accepts a minimal project and defaults the status', () => {
    expect(CreateProjectBodySchema.parse(valid).status).toBe('UPCOMING');
  });
  it('rejects a short name, bad type, http brochure, inverted price range, bad date', () => {
    expect(CreateProjectBodySchema.safeParse({ ...valid, name: 'A' }).success).toBe(false);
    expect(CreateProjectBodySchema.safeParse({ ...valid, type: 'CASTLE' }).success).toBe(false);
    expect(
      CreateProjectBodySchema.safeParse({ ...valid, brochureUrl: 'http://x.example/b.pdf' })
        .success,
    ).toBe(false);
    expect(
      CreateProjectBodySchema.safeParse({ ...valid, brochureUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
    expect(
      CreateProjectBodySchema.safeParse({ ...valid, priceRange: { min: 10, max: 5 } }).success,
    ).toBe(false);
    expect(CreateProjectBodySchema.safeParse({ ...valid, launchDate: 'soon' }).success).toBe(false);
  });
  it('accepts a full project', () => {
    const r = CreateProjectBodySchema.safeParse({
      ...valid,
      status: 'ONGOING',
      launchDate: '2026-03-01',
      priceRange: { min: 5_000_000, max: 12_000_000 },
      brochureUrl: 'https://cdn.example.com/brochure.pdf',
      description: 'Twelve floors.',
    });
    expect(r.success).toBe(true);
  });
  it('update needs at least one field', () => {
    expect(UpdateProjectBodySchema.safeParse({}).success).toBe(false);
    expect(UpdateProjectBodySchema.safeParse({ status: 'COMPLETED' }).success).toBe(true);
  });
});

describe('unit and block schemas', () => {
  const unit = { unitNo: 'A-101', floor: 1, sizeSqft: 1250.5, bedrooms: 3, price: 8_500_000 };
  it('accepts a unit and defaults the type', () => {
    expect(CreateUnitBodySchema.parse(unit).unitType).toBe('APARTMENT');
  });
  it.each([
    ['empty unit number', { unitNo: '  ' }],
    ['unit number with markup', { unitNo: '<b>1</b>' }],
    ['fractional floor', { floor: 1.5 }],
    ['floor too high', { floor: 500 }],
    ['zero size', { sizeSqft: 0 }],
    ['negative bedrooms', { bedrooms: -1 }],
    ['fractional price', { price: 10.5 }],
    ['zero price', { price: 0 }],
    ['unknown facing', { facing: 'UP' }],
    ['invalid block id', { blockId: 'nope' }],
  ])('rejects %s', (_name, patch) => {
    expect(CreateUnitBodySchema.safeParse({ ...unit, ...patch }).success).toBe(false);
  });
  it('a unit update cannot carry a status', () => {
    const parsed = UpdateUnitBodySchema.parse({ price: 1, status: 'SOLD' });
    expect(parsed).not.toHaveProperty('status');
    expect(UpdateUnitBodySchema.safeParse({}).success).toBe(false);
  });
  it('block needs a name', () => {
    expect(CreateBlockBodySchema.safeParse({ name: '' }).success).toBe(false);
    expect(CreateBlockBodySchema.safeParse({ name: 'Block A', floors: 12 }).success).toBe(true);
  });
});

describe('hold and status bodies', () => {
  it('hold defaults to one hour and is bounded', () => {
    expect(HoldUnitBodySchema.parse({}).minutes).toBe(DEFAULT_HOLD_MINUTES);
    expect(HoldUnitBodySchema.safeParse({ minutes: 0 }).success).toBe(false);
    expect(HoldUnitBodySchema.safeParse({ minutes: 60 * 24 * 8 }).success).toBe(false);
    expect(HoldUnitBodySchema.safeParse({ minutes: 1.5 }).success).toBe(false);
  });
  it('a manual status change cannot target HELD', () => {
    expect(ChangeUnitStatusBodySchema.safeParse({ status: 'HELD' }).success).toBe(false);
    expect(ChangeUnitStatusBodySchema.safeParse({ status: 'BOOKED' }).success).toBe(true);
  });
});
