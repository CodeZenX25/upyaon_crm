import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { RULE_FALLBACKS, SOURCE_MATCH_TYPES } from '@re-crm/shared';
import type { RuleFallback, SourceMatchType } from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * AssignmentRule: leads of one source (ad, ad set, campaign, form) go to one agent. Checked before
 * the generic rules in `assignmentconfigs`. Soft deleted, because audit entries point at it.
 * Two rules may name the same source (a holiday cover, for example): the lowest `priority` that is
 * active and inside its dates wins, then the oldest.
 * Indexes:
 *  - { matchType, metaId, priority }: find the rules for the ids of a lead
 *  - { createdAt: -1 }: the admin list
 */
export interface AssignmentRuleDoc extends SoftDeleteFields {
  matchType: SourceMatchType;
  metaId: string;
  metaName: string | null;
  agentId: Types.ObjectId;
  priority: number;
  active: boolean;
  fallback: RuleFallback;
  validFrom: Date | null;
  validTo: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
}

const objectId = mongoose.Schema.Types.ObjectId;
const schema = createSoftDeleteSchema<AssignmentRuleDoc>(
  {
    matchType: { type: String, enum: SOURCE_MATCH_TYPES, required: true },
    metaId: { type: String, required: true, maxlength: 100 },
    metaName: { type: String, default: null, maxlength: 200 },
    agentId: { type: objectId, required: true },
    priority: { type: Number, required: true, min: 1, max: 1000 },
    active: { type: Boolean, required: true },
    fallback: { type: String, enum: RULE_FALLBACKS, required: true },
    validFrom: { type: Date, default: null },
    validTo: { type: Date, default: null },
    createdBy: { type: objectId, default: null },
    updatedBy: { type: objectId, default: null },
  },
  { collection: 'assignmentrules' },
);
schema.index({ matchType: 1, metaId: 1, priority: 1 });
schema.index({ createdAt: -1 });

export const AssignmentRuleModel =
  (mongoose.models.AssignmentRule as SoftDeleteModel<AssignmentRuleDoc> | undefined) ??
  mongoose.model<AssignmentRuleDoc, SoftDeleteModel<AssignmentRuleDoc>>('AssignmentRule', schema);
