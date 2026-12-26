import { z } from 'zod';
import {
  CreateProjectBodySchema,
  CreateUnitBodySchema,
  ObjectIdSchema,
  ProjectStatusSchema,
  ProjectTypeSchema,
  UnitFacingSchema,
  type CreateProjectBody,
  type CreateUnitBody,
} from '@re-crm/shared';

const emptyTo = (replacement: undefined | null) => (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? replacement : v;
const toNumber = (v: unknown) =>
  typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v.replace(/,/g, ''))) : v;
const num = <T extends z.ZodType>(inner: T) => z.preprocess(toNumber, inner);
const optionalText = (max: number) =>
  z.preprocess(emptyTo(null), z.string().trim().max(max).nullable());

// ---- unit --------------------------------------------------------------------------------------
/** Inputs are strings (HTML inputs); the shared field rules do the real validation. */
export interface UnitFormValues {
  unitNo: string;
  blockId: string;
  unitType: string;
  floor: string;
  sizeSqft: string;
  bedrooms: string;
  facing: string;
  price: string;
}

export const UnitFormSchema = z.object({
  unitNo: CreateUnitBodySchema.shape.unitNo,
  blockId: z.preprocess(emptyTo(null), ObjectIdSchema.nullable()),
  unitType: CreateUnitBodySchema.shape.unitType,
  floor: num(CreateUnitBodySchema.shape.floor),
  sizeSqft: num(CreateUnitBodySchema.shape.sizeSqft),
  bedrooms: num(CreateUnitBodySchema.shape.bedrooms),
  facing: z.preprocess(emptyTo(null), UnitFacingSchema.nullable()),
  price: num(CreateUnitBodySchema.shape.price),
});

export function toUnitBody(values: UnitFormValues): CreateUnitBody {
  return CreateUnitBodySchema.parse(UnitFormSchema.parse(values));
}

// ---- project -----------------------------------------------------------------------------------
export interface ProjectFormValues {
  name: string;
  city: string;
  area: string;
  address: string;
  type: string;
  status: string;
  launchDate: string;
  priceMin: string;
  priceMax: string;
  totalUnits: string;
  brochureUrl: string;
  description: string;
}

const price = num(z.number().int().min(0).max(1_000_000_000_000).optional());

export const ProjectFormSchema = z
  .object({
    name: CreateProjectBodySchema.shape.name,
    city: z.string().trim().min(1).max(80),
    area: optionalText(80),
    address: optionalText(200),
    type: ProjectTypeSchema,
    status: ProjectStatusSchema,
    launchDate: z.preprocess(emptyTo(null), CreateProjectBodySchema.shape.launchDate),
    priceMin: price,
    priceMax: price,
    totalUnits: z.preprocess(
      (v) => (typeof v === 'string' ? (v.trim() === '' ? null : Number(v.replace(/,/g, ''))) : v),
      CreateProjectBodySchema.shape.totalUnits,
    ),
    brochureUrl: z.preprocess(emptyTo(null), CreateProjectBodySchema.shape.brochureUrl),
    description: optionalText(5000),
  })
  .superRefine((v, ctx) => {
    const hasMin = v.priceMin !== undefined;
    const hasMax = v.priceMax !== undefined;
    if (hasMin !== hasMax)
      ctx.addIssue({
        code: 'custom',
        path: [hasMin ? 'priceMax' : 'priceMin'],
        message: 'is required together with the other price',
      });
    else if (hasMin && hasMax && (v.priceMin as number) > (v.priceMax as number))
      ctx.addIssue({ code: 'custom', path: ['priceMax'], message: 'min must not exceed max' });
  });

export function toProjectBody(values: ProjectFormValues): CreateProjectBody {
  const v = ProjectFormSchema.parse(values);
  return CreateProjectBodySchema.parse({
    name: v.name,
    location: { city: v.city, area: v.area, address: v.address },
    type: v.type,
    status: v.status,
    launchDate: v.launchDate ?? null,
    priceRange:
      v.priceMin !== undefined && v.priceMax !== undefined
        ? { min: v.priceMin, max: v.priceMax }
        : null,
    totalUnits: v.totalUnits ?? null,
    brochureUrl: v.brochureUrl ?? null,
    description: v.description,
  });
}
