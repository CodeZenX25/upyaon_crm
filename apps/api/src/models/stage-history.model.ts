import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { LEAD_STAGES, LOST_REASONS } from '@re-crm/shared';
import type { LeadStage, LostReason } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * StageHistory: one row per stage move (and one for the lead's creation, from = null).
 * Append-only; rows are never edited or deleted.
 * Indexes: { leadId, at: -1 } for a lead's timeline, { to, at: -1 } for "how many reached X when".
 */
export interface StageHistoryDoc {
  leadId: Types.ObjectId;
  from: LeadStage | null;
  to: LeadStage;
  actorId: Types.ObjectId | null;
  at: Date;
  durationMs: number | null;
  lostReason: LostReason | null;
  note: string | null;
}

const schema = createBaseSchema<StageHistoryDoc>(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    from: { type: String, enum: [...LEAD_STAGES, null], default: null },
    to: { type: String, enum: LEAD_STAGES, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    at: { type: Date, required: true },
    durationMs: { type: Number, default: null, min: 0 },
    lostReason: { type: String, enum: [...LOST_REASONS, null], default: null },
    note: { type: String, default: null, maxlength: 500 },
  },
  { collection: 'stagehistories' },
);
schema.index({ leadId: 1, at: -1 });
schema.index({ to: 1, at: -1 });

export const StageHistoryModel =
  (mongoose.models.StageHistory as mongoose.Model<StageHistoryDoc> | undefined) ??
  mongoose.model<StageHistoryDoc>('StageHistory', schema);
