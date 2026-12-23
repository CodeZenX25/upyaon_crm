import { describe, expect, it } from 'vitest';
import { LEAD_SOURCES, LEAD_STAGES, LeadSourceSchema, LeadStageSchema, RoleSchema } from './index';

describe('enums', () => {
  it('accepts every declared value', () => {
    for (const s of LEAD_STAGES) expect(LeadStageSchema.parse(s)).toBe(s);
    for (const s of LEAD_SOURCES) expect(LeadSourceSchema.parse(s)).toBe(s);
    expect(RoleSchema.parse('ADMIN')).toBe('ADMIN');
  });
  it('rejects unknown values', () => {
    expect(RoleSchema.safeParse('root').success).toBe(false);
    expect(RoleSchema.safeParse('admin').success).toBe(false);
    expect(LeadStageSchema.safeParse('').success).toBe(false);
    expect(LeadSourceSchema.safeParse(undefined).success).toBe(false);
  });
});
