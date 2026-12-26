import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { ACTIVITY_DIRECTIONS, ACTIVITY_OUTCOMES, ACTIVITY_TYPES } from '@re-crm/shared';
import type { ActivityType } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadActivity: calls, messages, emails, notes and visits on a lead. Append-only.
 * A merge re-points the source lead's activities at the surviving lead (nothing is dropped) and
 * remembers where each came from in `mergedFromLeadId`.
 * Indexes: { leadId, occurredAt: -1 } timeline; { actorId, occurredAt: -1 } "what did this agent do".
 */
export interface LeadActivityDoc {
  leadId: Types.ObjectId;
  type: ActivityType;
  direction: 'outbound' | 'inbound' | null;
  outcome: string | null;
  durationSeconds: number | null;
  summary: string | null;
  occurredAt: Date;
  actorId: Types.ObjectId | null;
  system: boolean;
  projectId: Types.ObjectId | null;
  mergedFromLeadId: Types.ObjectId | null;
}

const schema = createBaseSchema<LeadActivityDoc>(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    type: { type: String, enum: ACTIVITY_TYPES, required: true },
    direction: { type: String, enum: [...ACTIVITY_DIRECTIONS, null], default: null },
    outcome: { type: String, enum: [...ACTIVITY_OUTCOMES, null], default: null },
    durationSeconds: { type: Number, default: null, min: 0, max: 86_400 },
    summary: { type: String, default: null, maxlength: 2000 },
    occurredAt: { type: Date, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    system: { type: Boolean, default: false },
    projectId: { type: mongoose.Schema.Types.ObjectId, default: null },
    mergedFromLeadId: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'leadactivities' },
);
schema.index({ leadId: 1, occurredAt: -1 });
schema.index({ actorId: 1, occurredAt: -1 });

export const LeadActivityModel =
  (mongoose.models.LeadActivity as mongoose.Model<LeadActivityDoc> | undefined) ??
  mongoose.model<LeadActivityDoc>('LeadActivity', schema);
