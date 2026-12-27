import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { LEAD_SOURCES } from '@re-crm/shared';
import type { LeadSource } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadImportTemplate: the column mapping and options of the last successful import of a file with
 * these columns, so the next one needs one click. Shared by everyone who may import. Consent is
 * deliberately not stored as given: it is confirmed for every file.
 * Indexes: { signature } UNIQUE (SHA-256 of the normalized, sorted header names).
 */
export interface LeadImportTemplateDoc {
  signature: string;
  mapping: Record<string, string>;
  statusMap: Array<{ value: string; stage: string }>;
  source: LeadSource;
  duplicates: 'merge' | 'skip';
  consentSource: string | null;
  updatedBy: Types.ObjectId;
}

const schema = createBaseSchema<LeadImportTemplateDoc>(
  {
    signature: { type: String, required: true, maxlength: 64 },
    mapping: { type: mongoose.Schema.Types.Mixed, default: {} },
    statusMap: { type: [mongoose.Schema.Types.Mixed], default: [] },
    source: { type: String, enum: LEAD_SOURCES, required: true },
    duplicates: { type: String, enum: ['merge', 'skip'], required: true },
    consentSource: { type: String, default: null, maxlength: 100 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { collection: 'leadimporttemplates' },
);
schema.index({ signature: 1 }, { unique: true });

export const LeadImportTemplateModel =
  (mongoose.models.LeadImportTemplate as mongoose.Model<LeadImportTemplateDoc> | undefined) ??
  mongoose.model<LeadImportTemplateDoc>('LeadImportTemplate', schema);
