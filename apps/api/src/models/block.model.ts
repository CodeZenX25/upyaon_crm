import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * Block / tower / phase inside a project. A block with units cannot be deleted.
 * Indexes:
 *  - { projectId, name } UNIQUE among non-deleted blocks (also serves "blocks of a project")
 */
export interface BlockDoc extends SoftDeleteFields {
  projectId: Types.ObjectId;
  name: string;
  floors?: number | null;
}

const blockSchema = createSoftDeleteSchema<BlockDoc>(
  {
    projectId: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    floors: { type: Number, default: null, min: 1, max: 200 },
  },
  { collection: 'blocks' },
);
blockSchema.index(
  { projectId: 1, name: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);

export const BlockModel =
  (mongoose.models.Block as SoftDeleteModel<BlockDoc> | undefined) ??
  mongoose.model<BlockDoc, SoftDeleteModel<BlockDoc>>('Block', blockSchema);
