import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { PROJECT_STATUSES, PROJECT_TYPES } from '@re-crm/shared';
import type { ProjectStatus, ProjectType } from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * Project (a real-estate development). Soft-deleted; deleting a project also soft-deletes its
 * blocks and units, and is refused while any unit is held, booked or sold.
 * Indexes:
 *  - { name } UNIQUE among non-deleted projects (partial: deletedAt is null)
 *  - { status, createdAt: -1 }: the project list filtered by status
 *  - { type, createdAt: -1 }: the project list filtered by type
 *  - { 'location.city', createdAt: -1 }: the project list filtered by city
 */
export interface ProjectDoc extends SoftDeleteFields {
  name: string;
  location: { city: string; area?: string | null; address?: string | null };
  type: ProjectType;
  status: ProjectStatus;
  launchDate?: Date | null;
  /** Whole BDT. */
  priceRange?: { min: number; max: number } | null;
  totalUnits?: number | null;
  brochureUrl?: string | null;
  description?: string | null;
  createdBy?: Types.ObjectId | null;
}

const projectSchema = createSoftDeleteSchema<ProjectDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    location: {
      city: { type: String, required: true, trim: true, maxlength: 80 },
      area: { type: String, default: null, trim: true, maxlength: 80 },
      address: { type: String, default: null, trim: true, maxlength: 200 },
    },
    type: { type: String, enum: PROJECT_TYPES, required: true },
    status: { type: String, enum: PROJECT_STATUSES, required: true, default: 'UPCOMING' },
    launchDate: { type: Date, default: null },
    priceRange: {
      type: new mongoose.Schema({ min: Number, max: Number }, { _id: false }),
      default: null,
    },
    totalUnits: { type: Number, default: null, min: 1, max: 100000 },
    brochureUrl: { type: String, default: null, maxlength: 500 },
    description: { type: String, default: null, maxlength: 5000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'projects' },
);
projectSchema.index(
  { name: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
projectSchema.index({ status: 1, createdAt: -1 });
projectSchema.index({ type: 1, createdAt: -1 });
projectSchema.index({ 'location.city': 1, createdAt: -1 });

export const ProjectModel =
  (mongoose.models.Project as SoftDeleteModel<ProjectDoc> | undefined) ??
  mongoose.model<ProjectDoc, SoftDeleteModel<ProjectDoc>>('Project', projectSchema);
