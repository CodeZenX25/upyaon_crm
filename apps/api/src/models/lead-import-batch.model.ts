import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { LEAD_SOURCES } from '@re-crm/shared';
import type { LeadImportRowError, LeadSource } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadImportBatch: one real (not dry-run) CSV import. Every lead it created carries
 * `importBatchId`, so a batch can be traced and its leads listed. The row errors are kept
 * (capped) so the report can be downloaded again later.
 *
 * Indexes:
 *  - { createdAt: -1 }: the history list
 *  - { createdBy, createdAt: -1 }: "my imports"
 */
export interface LeadImportBatchDoc {
  fileName: string;
  source: LeadSource;
  status: 'running' | 'completed' | 'failed';
  duplicates: 'merge' | 'skip';
  dryRun: false;
  mapping: Record<string, string>;
  totalRows: number;
  created: number;
  merged: number;
  skipped: number;
  invalid: number;
  failed: number;
  enriched: number;
  invalidPhone: number;
  warnings: number;
  rowErrors: LeadImportRowError[];
  errorsTruncated: boolean;
  startedAt: Date;
  finishedAt: Date | null;
  createdBy: Types.ObjectId;
}

const schema = createBaseSchema<LeadImportBatchDoc>(
  {
    fileName: { type: String, required: true, maxlength: 200 },
    source: { type: String, enum: LEAD_SOURCES, required: true },
    status: { type: String, enum: ['running', 'completed', 'failed'], required: true },
    duplicates: { type: String, enum: ['merge', 'skip'], required: true },
    dryRun: { type: Boolean, default: false },
    mapping: { type: mongoose.Schema.Types.Mixed, default: {} },
    totalRows: { type: Number, default: 0 },
    created: { type: Number, default: 0 },
    merged: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    enriched: { type: Number, default: 0 },
    invalidPhone: { type: Number, default: 0 },
    warnings: { type: Number, default: 0 },
    invalid: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    rowErrors: { type: [mongoose.Schema.Types.Mixed], default: [] },
    errorsTruncated: { type: Boolean, default: false },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { collection: 'leadimportbatches' },
);
schema.index({ createdAt: -1 });
schema.index({ createdBy: 1, createdAt: -1 });

export const LeadImportBatchModel =
  (mongoose.models.LeadImportBatch as mongoose.Model<LeadImportBatchDoc> | undefined) ??
  mongoose.model<LeadImportBatchDoc>('LeadImportBatch', schema);
