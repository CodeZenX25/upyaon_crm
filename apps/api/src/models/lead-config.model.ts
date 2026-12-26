import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import type { AssignmentConfigBody, PipelineConfigBody } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * Settings documents for the lead domain. Each collection holds ONE document (key "default").
 *  - pipelineconfigs:   { key } UNIQUE. Ordered stages, required fields, SLA minutes, allowed moves.
 *  - assignmentconfigs: { key } UNIQUE. Auto-assign switch, default strategy, ordered rules.
 *  - assignmentcounters:{ key } UNIQUE. Round-robin positions, bumped atomically with $inc.
 */
export interface PipelineConfigDoc extends PipelineConfigBody {
  key: string;
  updatedBy: Types.ObjectId | null;
}
export interface AssignmentConfigDoc extends AssignmentConfigBody {
  key: string;
  updatedBy: Types.ObjectId | null;
}
export interface AssignmentCounterDoc {
  key: string;
  n: number;
}

const pipelineSchema = createBaseSchema<PipelineConfigDoc>(
  {
    key: { type: String, required: true },
    stages: { type: [mongoose.Schema.Types.Mixed], required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'pipelineconfigs' },
);
pipelineSchema.index({ key: 1 }, { unique: true });

const assignmentSchema = createBaseSchema<AssignmentConfigDoc>(
  {
    key: { type: String, required: true },
    enabled: { type: Boolean, required: true },
    defaultStrategy: { type: String, required: true },
    rules: { type: [mongoose.Schema.Types.Mixed], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'assignmentconfigs' },
);
assignmentSchema.index({ key: 1 }, { unique: true });

const counterSchema = createBaseSchema<AssignmentCounterDoc>(
  {
    key: { type: String, required: true },
    n: { type: Number, required: true, default: 0 },
  },
  { collection: 'assignmentcounters' },
);
counterSchema.index({ key: 1 }, { unique: true });

export const PipelineConfigModel =
  (mongoose.models.PipelineConfig as mongoose.Model<PipelineConfigDoc> | undefined) ??
  mongoose.model<PipelineConfigDoc>('PipelineConfig', pipelineSchema);
export const AssignmentConfigModel =
  (mongoose.models.AssignmentConfig as mongoose.Model<AssignmentConfigDoc> | undefined) ??
  mongoose.model<AssignmentConfigDoc>('AssignmentConfig', assignmentSchema);
export const AssignmentCounterModel =
  (mongoose.models.AssignmentCounter as mongoose.Model<AssignmentCounterDoc> | undefined) ??
  mongoose.model<AssignmentCounterDoc>('AssignmentCounter', counterSchema);
