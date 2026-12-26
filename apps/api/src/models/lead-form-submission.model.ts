import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadFormSubmission: the idempotency record of one public form submission. The browser makes up a
 * `submissionId` once per page view; a retry or double click sends the same id and finds this row
 * instead of creating the lead (and its touchpoint) a second time.
 *
 * `phoneHash` is a SHA-256 of the E.164 number (never the number itself): it lets us tell "the same
 * submission again" from "a different person reusing an id" without keeping the phone here.
 *
 * Indexes:
 *  - { formKey, submissionId } UNIQUE: the atomic "first request wins" claim
 *  - { expiresAt } TTL (expireAfterSeconds: 0): rows disappear after the replay window
 */
export interface LeadFormSubmissionDoc {
  formKey: string;
  submissionId: string;
  phoneHash: string;
  status: 'processing' | 'done';
  leadId: Types.ObjectId | null;
  lockedUntil: Date;
  expiresAt: Date;
}

const schema = createBaseSchema<LeadFormSubmissionDoc>(
  {
    formKey: { type: String, required: true, maxlength: 40 },
    submissionId: { type: String, required: true, maxlength: 64 },
    phoneHash: { type: String, required: true, maxlength: 64 },
    status: { type: String, enum: ['processing', 'done'], required: true },
    leadId: { type: mongoose.Schema.Types.ObjectId, default: null },
    lockedUntil: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'leadformsubmissions' },
);
schema.index({ formKey: 1, submissionId: 1 }, { unique: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const LeadFormSubmissionModel =
  (mongoose.models.LeadFormSubmission as mongoose.Model<LeadFormSubmissionDoc> | undefined) ??
  mongoose.model<LeadFormSubmissionDoc>('LeadFormSubmission', schema);
