import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { createBaseSchema } from '../lib/base-schema';

/**
 * MetaSyncRun: the result of one reconciliation of one page.
 * Indexes: { connectionId, startedAt: -1 } (latest run), { startedAt } TTL (kept 90 days).
 */
export interface MetaSyncRunDoc {
  connectionId: Types.ObjectId;
  status: 'running' | 'completed' | 'failed';
  startedAt: Date;
  finishedAt: Date | null;
  formsChecked: number;
  leadsChecked: number;
  missing: number;
  errorCode: string | null;
}

const count = { type: Number, default: 0 };
const schema = createBaseSchema<MetaSyncRunDoc>(
  {
    connectionId: { type: mongoose.Schema.Types.ObjectId, required: true },
    status: { type: String, enum: ['running', 'completed', 'failed'], required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    formsChecked: count,
    leadsChecked: count,
    missing: count,
    errorCode: { type: String, default: null, maxlength: 50 },
  },
  { collection: 'metasyncruns' },
);
schema.index({ connectionId: 1, startedAt: -1 });
schema.index({ startedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export const MetaSyncRunModel =
  (mongoose.models.MetaSyncRun as mongoose.Model<MetaSyncRunDoc> | undefined) ??
  mongoose.model<MetaSyncRunDoc>('MetaSyncRun', schema);
