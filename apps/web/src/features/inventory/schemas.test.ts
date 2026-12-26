import { describe, expect, it } from 'vitest';
import { ProjectFormSchema, UnitFormSchema, toProjectBody, toUnitBody } from './schemas';

const unit = {
  unitNo: 'a-101',
  blockId: '',
  unitType: 'APARTMENT',
  floor: '3',
  sizeSqft: '1,250',
  bedrooms: '3',
  facing: '',
  price: '9,500,000',
};
const project = {
  name: 'Lake View',
  city: 'Dhaka',
  area: '',
  address: '',
  type: 'RESIDENTIAL',
  status: 'UPCOMING',
  launchDate: '',
  priceMin: '',
  priceMax: '',
  totalUnits: '',
  brochureUrl: '',
  description: '',
};

describe('UnitFormSchema', () => {
  it('turns form strings into a typed body (commas stripped, blanks become null)', () => {
    const body = toUnitBody(unit);
    expect(body).toMatchObject({
      sizeSqft: 1250,
      price: 9500000,
      floor: 3,
      blockId: null,
      facing: null,
    });
  });

  it('rejects bad numbers and bad unit numbers', () => {
    expect(UnitFormSchema.safeParse({ ...unit, price: 'abc' }).success).toBe(false);
    expect(UnitFormSchema.safeParse({ ...unit, bedrooms: '2.5' }).success).toBe(false);
    expect(UnitFormSchema.safeParse({ ...unit, unitNo: 'bad no!' }).success).toBe(false);
    expect(UnitFormSchema.safeParse({ ...unit, floor: '' }).success).toBe(false);
  });
});

describe('ProjectFormSchema', () => {
  it('builds a body without a price range or launch date', () => {
    expect(toProjectBody(project)).toMatchObject({
      priceRange: null,
      launchDate: null,
      brochureUrl: null,
    });
  });

  it('needs both prices or neither, and min must not exceed max', () => {
    expect(ProjectFormSchema.safeParse({ ...project, priceMin: '100' }).success).toBe(false);
    expect(
      ProjectFormSchema.safeParse({ ...project, priceMin: '200', priceMax: '100' }).success,
    ).toBe(false);
    expect(toProjectBody({ ...project, priceMin: '100', priceMax: '200' }).priceRange).toEqual({
      min: 100,
      max: 200,
    });
  });

  it('totalUnits is optional, whole and positive', () => {
    expect(toProjectBody(project).totalUnits).toBeNull();
    expect(toProjectBody({ ...project, totalUnits: '120' }).totalUnits).toBe(120);
    expect(ProjectFormSchema.safeParse({ ...project, totalUnits: '0' }).success).toBe(false);
    expect(ProjectFormSchema.safeParse({ ...project, totalUnits: '2.5' }).success).toBe(false);
  });

  it('only accepts https brochure links', () => {
    expect(
      ProjectFormSchema.safeParse({ ...project, brochureUrl: 'http://x.com/a.pdf' }).success,
    ).toBe(false);
    expect(
      ProjectFormSchema.safeParse({ ...project, brochureUrl: 'https://x.com/a.pdf' }).success,
    ).toBe(true);
  });
});
