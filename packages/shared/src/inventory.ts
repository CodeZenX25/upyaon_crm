import { z } from 'zod';
import { ObjectIdSchema } from './auth';

// ---- enums ------------------------------------------------------------------------------------
export const PROJECT_TYPES = ['RESIDENTIAL', 'COMMERCIAL', 'MIXED_USE', 'LAND'] as const;
export const ProjectTypeSchema = z.enum(PROJECT_TYPES);
export type ProjectType = z.infer<typeof ProjectTypeSchema>;

export const PROJECT_STATUSES = ['UPCOMING', 'ONGOING', 'COMPLETED', 'ON_HOLD'] as const;
export const ProjectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const UNIT_STATUSES = ['AVAILABLE', 'HELD', 'BOOKED', 'SOLD'] as const;
export const UnitStatusSchema = z.enum(UNIT_STATUSES);
export type UnitStatus = z.infer<typeof UnitStatusSchema>;

export const UNIT_TYPES = [
  'APARTMENT',
  'DUPLEX',
  'PENTHOUSE',
  'STUDIO',
  'SHOP',
  'OFFICE',
  'PLOT',
] as const;
export const UnitTypeSchema = z.enum(UNIT_TYPES);
export type UnitType = z.infer<typeof UnitTypeSchema>;

export const UNIT_FACINGS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export const UnitFacingSchema = z.enum(UNIT_FACINGS);
export type UnitFacing = z.infer<typeof UnitFacingSchema>;

// ---- unit status state machine ----------------------------------------------------------------
/**
 * Allowed unit status transitions. The single source of truth: the API enforces it and the UI
 * uses it to decide which actions to offer. SOLD is terminal.
 *
 *   AVAILABLE -> HELD      (hold: sales roles, time-boxed)
 *   AVAILABLE -> BOOKED    (manager marks a direct booking)
 *   HELD      -> AVAILABLE (release by the holder / manager, or automatic on expiry)
 *   HELD      -> BOOKED
 *   BOOKED    -> SOLD
 *   BOOKED    -> AVAILABLE (booking cancelled)
 */
export const UNIT_TRANSITIONS: Readonly<Record<UnitStatus, readonly UnitStatus[]>> = {
  AVAILABLE: ['HELD', 'BOOKED'],
  HELD: ['AVAILABLE', 'BOOKED'],
  BOOKED: ['SOLD', 'AVAILABLE'],
  SOLD: [],
};

export function canTransition(from: UnitStatus, to: UnitStatus): boolean {
  return UNIT_TRANSITIONS[from].includes(to);
}

/** Targets a manager may pick on the status endpoint. HELD goes through the hold endpoint. */
export const MANUAL_STATUS_TARGETS = ['AVAILABLE', 'BOOKED', 'SOLD'] as const;

/** Collection names the worker uses to touch inventory without importing API models. */
export const UNITS_COLLECTION_NAME = 'units';
export const AUDIT_LOGS_COLLECTION_NAME = 'auditlogs';

export const DEFAULT_HOLD_MINUTES = 60;
export const MAX_HOLD_MINUTES = 7 * 24 * 60;

// ---- field schemas ----------------------------------------------------------------------------
const trimmed = (max: number, min = 1) => z.string().trim().min(min).max(max);
const DateStringSchema = z
  .string()
  .refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), 'must be a date');
/** Whole currency units (BDT); no fractions. */
const MoneySchema = z.number().int().min(0).max(1_000_000_000_000);

const LocationSchema = z.object({
  city: trimmed(80),
  area: trimmed(80).nullable().optional(),
  address: trimmed(200).nullable().optional(),
});

const PriceRangeSchema = z
  .object({ min: MoneySchema, max: MoneySchema })
  .refine((v) => v.min <= v.max, { message: 'min must not exceed max', path: ['max'] });

const BrochureUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      return new URL(v).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an https URL');

// ---- request bodies ---------------------------------------------------------------------------
const ProjectFieldsSchema = z.object({
  name: trimmed(120, 2),
  location: LocationSchema,
  type: ProjectTypeSchema,
  status: ProjectStatusSchema.default('UPCOMING'),
  launchDate: DateStringSchema.nullable().optional(),
  priceRange: PriceRangeSchema.nullable().optional(),
  /** How many units the project is planned to have (a target; real units are added or imported). */
  totalUnits: z.number().int().min(1).max(100_000).nullable().optional(),
  brochureUrl: BrochureUrlSchema.nullable().optional(),
  description: trimmed(5000).nullable().optional(),
});
export const CreateProjectBodySchema = ProjectFieldsSchema;
export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

export const UpdateProjectBodySchema = ProjectFieldsSchema.partial()
  .extend({ status: ProjectStatusSchema.optional() })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateProjectBody = z.infer<typeof UpdateProjectBodySchema>;

export const CreateBlockBodySchema = z.object({
  name: trimmed(60),
  floors: z.number().int().min(1).max(200).nullable().optional(),
});
export type CreateBlockBody = z.infer<typeof CreateBlockBodySchema>;
export const UpdateBlockBodySchema = CreateBlockBodySchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  'at least one field is required',
);
export type UpdateBlockBody = z.infer<typeof UpdateBlockBodySchema>;

export const UNIT_NO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/;
const UnitFieldsSchema = z.object({
  unitNo: z.string().trim().regex(UNIT_NO_PATTERN, 'letters, digits and - _ . / only, max 30'),
  blockId: ObjectIdSchema.nullable().optional(),
  unitType: UnitTypeSchema.default('APARTMENT'),
  floor: z.number().int().min(-5).max(200),
  sizeSqft: z.number().positive().max(1_000_000),
  bedrooms: z.number().int().min(0).max(20),
  facing: UnitFacingSchema.nullable().optional(),
  price: MoneySchema.min(1),
});
export const CreateUnitBodySchema = UnitFieldsSchema;
export type CreateUnitBody = z.infer<typeof CreateUnitBodySchema>;
/** Status is never edited here: it only changes through the state machine endpoints. */
export const UpdateUnitBodySchema = UnitFieldsSchema.partial()
  .extend({ unitType: UnitTypeSchema.optional() })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateUnitBody = z.infer<typeof UpdateUnitBodySchema>;

export const HoldUnitBodySchema = z.object({
  minutes: z.number().int().min(1).max(MAX_HOLD_MINUTES).default(DEFAULT_HOLD_MINUTES),
});
export type HoldUnitBody = z.infer<typeof HoldUnitBodySchema>;

export const ChangeUnitStatusBodySchema = z.object({
  status: z.enum(MANUAL_STATUS_TARGETS),
  reason: trimmed(200).optional(),
});
export type ChangeUnitStatusBody = z.infer<typeof ChangeUnitStatusBodySchema>;

export const ProjectIdParamsSchema = z.object({ id: ObjectIdSchema });
export const BlockParamsSchema = z.object({ id: ObjectIdSchema });

// ---- responses --------------------------------------------------------------------------------
export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  location: z.object({
    city: z.string(),
    area: z.string().nullable(),
    address: z.string().nullable(),
  }),
  type: ProjectTypeSchema,
  status: ProjectStatusSchema,
  launchDate: z.string().nullable(),
  priceRange: z.object({ min: z.number(), max: z.number() }).nullable(),
  totalUnits: z.number().nullable(),
  brochureUrl: z.string().nullable(),
  description: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const BlockSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  floors: z.number().nullable(),
});
export type Block = z.infer<typeof BlockSchema>;

export const UnitSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  blockId: z.string().nullable(),
  unitNo: z.string(),
  unitType: UnitTypeSchema,
  floor: z.number(),
  sizeSqft: z.number(),
  bedrooms: z.number(),
  facing: UnitFacingSchema.nullable(),
  price: z.number(),
  status: UnitStatusSchema,
  holdUntil: z.string().nullable(),
  holdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Unit = z.infer<typeof UnitSchema>;

export const StatusCountsSchema = z.object({
  AVAILABLE: z.number().int(),
  HELD: z.number().int(),
  BOOKED: z.number().int(),
  SOLD: z.number().int(),
});
export type StatusCounts = z.infer<typeof StatusCountsSchema>;

export const emptyCounts = (): StatusCounts => ({ AVAILABLE: 0, HELD: 0, BOOKED: 0, SOLD: 0 });
export const totalOf = (c: StatusCounts): number => c.AVAILABLE + c.HELD + c.BOOKED + c.SOLD;

/** Share of units with status SOLD, 0-100, one decimal. 0 when there are no units. */
export function soldOutPercent(c: StatusCounts): number {
  const total = totalOf(c);
  return total === 0 ? 0 : Math.round((c.SOLD / total) * 1000) / 10;
}

const StatsBucketSchema = z.object({
  total: z.number().int(),
  counts: StatusCountsSchema,
  soldOutPercent: z.number(),
});
export const InventoryStatsSchema = z.object({
  projects: z.array(
    StatsBucketSchema.extend({
      projectId: z.string(),
      name: z.string(),
      byType: z.array(StatsBucketSchema.extend({ unitType: UnitTypeSchema })),
    }),
  ),
  totals: StatsBucketSchema,
});
export type InventoryStats = z.infer<typeof InventoryStatsSchema>;

// ---- CSV import -------------------------------------------------------------------------------
export const IMPORT_ERROR_CODES = [
  'REQUIRED',
  'INVALID_NUMBER',
  'INVALID_INTEGER',
  'OUT_OF_RANGE',
  'INVALID_ENUM',
  'INVALID_FORMAT',
  'TOO_LONG',
  'COLUMN_COUNT',
  'DUPLICATE_IN_FILE',
  'DUPLICATE_EXISTING',
  'UNKNOWN_BLOCK',
] as const;
export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

export const IMPORT_FILE_REASONS = [
  'EMPTY_FILE',
  'NO_ROWS',
  'MISSING_COLUMNS',
  'DUPLICATE_COLUMNS',
  'TOO_MANY_ROWS',
  'UNTERMINATED_QUOTE',
] as const;
export type ImportFileReason = (typeof IMPORT_FILE_REASONS)[number];

export const ImportRowErrorSchema = z.object({
  /** Record number in the file; the header is row 1, the first data row is row 2. */
  row: z.number().int(),
  column: z.string(),
  code: z.enum(IMPORT_ERROR_CODES),
  value: z.string(),
});
export type ImportRowError = z.infer<typeof ImportRowErrorSchema>;

export const ImportResultSchema = z.object({
  dryRun: z.boolean(),
  totalRows: z.number().int(),
  validRows: z.number().int(),
  invalidRows: z.number().int(),
  /** Units written (always 0 for a dry run). */
  created: z.number().int(),
  errors: z.array(ImportRowErrorSchema),
  /** True when `errors` was cut to the first ones; the counts above stay exact. */
  errorsTruncated: z.boolean(),
  ignoredColumns: z.array(z.string()),
});
export type ImportResult = z.infer<typeof ImportResultSchema>;

export const IMPORT_MAX_REPORTED_ERRORS = 2000;
