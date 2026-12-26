import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadFilter: a user's saved list filter (the query string of a lead list). Private to its owner.
 * Indexes: { ownerId, nameKey } UNIQUE: a person cannot save two filters with the same name.
 */
export interface LeadFilterDoc {
  ownerId: Types.ObjectId;
  name: string;
  nameKey: string;
  query: string;
}

const schema = createBaseSchema<LeadFilterDoc>(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    nameKey: { type: String, required: true, maxlength: 60 },
    query: { type: String, required: true, maxlength: 1000 },
  },
  { collection: 'leadfilters' },
);
schema.index({ ownerId: 1, nameKey: 1 }, { unique: true });

export const LeadFilterModel =
  (mongoose.models.LeadFilter as mongoose.Model<LeadFilterDoc> | undefined) ??
  mongoose.model<LeadFilterDoc>('LeadFilter', schema);
