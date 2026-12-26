import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { UNIT_FACINGS, UNIT_STATUSES, UNIT_TYPES, normalizeUnitNo } from '@re-crm/shared';
import type { UnitFacing, UnitStatus, UnitType } from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * Unit (one sellable flat / shop / plot). `status` only changes through the state machine in
 * unit.service (every change is a single atomic conditional update). A HELD unit has `holdBy`
 * and `holdUntil`; the worker releases it when the hold expires.
 * Indexes:
 *  - { projectId, unitNoKey } UNIQUE among non-deleted units (unitNoKey = upper-cased unitNo,
 *    so "a-101" and "A-101" collide)
 *  - { projectId, status, floor }: the inventory grid filtered by status, ordered by floor
 *  - { projectId, blockId, floor }: the grid filtered by block
 *  - { holdUntil } partial (status = HELD): the worker finds expired holds without scanning units
 *  - { holdBy } partial (status = HELD): "my holds"
 */
export interface UnitDoc extends SoftDeleteFields {
  projectId: Types.ObjectId;
  blockId?: Types.ObjectId | null;
  unitNo: string;
  unitNoKey: string;
  unitType: UnitType;
  floor: number;
  sizeSqft: number;
  bedrooms: number;
  facing?: UnitFacing | null;
  /** Whole BDT. */
  price: number;
  status: UnitStatus;
  holdUntil?: Date | null;
  holdBy?: Types.ObjectId | null;
}

const unitSchema = createSoftDeleteSchema<UnitDoc>(
  {
    projectId: { type: mongoose.Schema.Types.ObjectId, required: true },
    blockId: { type: mongoose.Schema.Types.ObjectId, default: null },
    unitNo: { type: String, required: true, trim: true, maxlength: 30 },
    unitNoKey: { type: String, required: true, maxlength: 30 },
    unitType: { type: String, enum: UNIT_TYPES, required: true, default: 'APARTMENT' },
    floor: { type: Number, required: true, min: -5, max: 200 },
    sizeSqft: { type: Number, required: true, min: 0.01, max: 1_000_000 },
    bedrooms: { type: Number, required: true, min: 0, max: 20 },
    facing: { type: String, enum: [...UNIT_FACINGS, null], default: null },
    price: { type: Number, required: true, min: 1, max: 1_000_000_000_000 },
    status: { type: String, enum: UNIT_STATUSES, required: true, default: 'AVAILABLE' },
    holdUntil: { type: Date, default: null },
    holdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'units' },
);
unitSchema.pre('validate', function () {
  if (this.unitNo) this.unitNoKey = normalizeUnitNo(this.unitNo);
});
unitSchema.index(
  { projectId: 1, unitNoKey: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
unitSchema.index({ projectId: 1, status: 1, floor: 1 });
unitSchema.index({ projectId: 1, blockId: 1, floor: 1 });
unitSchema.index({ holdUntil: 1 }, { partialFilterExpression: { status: 'HELD' } });
unitSchema.index({ holdBy: 1 }, { partialFilterExpression: { status: 'HELD' } });

export const UnitModel =
  (mongoose.models.Unit as SoftDeleteModel<UnitDoc> | undefined) ??
  mongoose.model<UnitDoc, SoftDeleteModel<UnitDoc>>('Unit', unitSchema);
