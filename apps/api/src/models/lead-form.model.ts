import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { FORM_FIELD_KEYS, FORM_STATUSES } from '@re-crm/shared';
import type { FormFieldKey, FormStatus } from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * LeadForm: the settings of one website capture form. Soft deleted: a deleted form stops accepting
 * submissions (its key never comes back) but the leads it captured keep their attribution.
 *
 * `formKey` is the public, unguessable identifier that goes into the snippet. It is not a secret
 * (anyone can read it from the page); the origin allowlist, honeypot, rate limit and consent
 * check are what protect the endpoint.
 *
 * Indexes:
 *  - { formKey } UNIQUE: the public lookup (never reused, even after delete)
 *  - { status, createdAt: -1 }: the admin list
 *  - { projectId }: forms of one project
 */
export interface LeadFormField {
  key: FormFieldKey;
  label: string;
  required: boolean;
}

export interface LeadFormDoc extends SoftDeleteFields {
  formKey: string;
  name: string;
  status: FormStatus;
  projectId: Types.ObjectId | null;
  fields: LeadFormField[];
  consentText: string;
  consentWhatsapp: boolean;
  thankYouMessage: string;
  thankYouUrl: string | null;
  assignment: { strategy: 'round_robin' | 'by_load'; agentIds: Types.ObjectId[] } | null;
  allowedOrigins: string[];
  captchaRequired: boolean;
  submissionCount: number;
  lastSubmissionAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
}

const objectId = mongoose.Schema.Types.ObjectId;

const schema = createSoftDeleteSchema<LeadFormDoc>(
  {
    formKey: { type: String, required: true, immutable: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: FORM_STATUSES, default: 'active' },
    projectId: { type: objectId, default: null },
    fields: {
      type: [
        new mongoose.Schema(
          {
            key: { type: String, enum: FORM_FIELD_KEYS, required: true },
            label: { type: String, required: true, maxlength: 80 },
            required: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    consentText: { type: String, required: true, maxlength: 1000 },
    consentWhatsapp: { type: Boolean, default: false },
    thankYouMessage: { type: String, required: true, maxlength: 500 },
    thankYouUrl: { type: String, default: null, maxlength: 2000 },
    assignment: {
      type: new mongoose.Schema(
        {
          strategy: { type: String, enum: ['round_robin', 'by_load'], required: true },
          agentIds: { type: [objectId], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },
    allowedOrigins: { type: [String], default: [] },
    captchaRequired: { type: Boolean, default: false },
    submissionCount: { type: Number, default: 0, min: 0 },
    lastSubmissionAt: { type: Date, default: null },
    createdBy: { type: objectId, default: null },
    updatedBy: { type: objectId, default: null },
  },
  { collection: 'leadforms' },
);
schema.index({ formKey: 1 }, { unique: true });
schema.index({ status: 1, createdAt: -1 });
schema.index({ projectId: 1 });

export const LeadFormModel =
  (mongoose.models.LeadForm as SoftDeleteModel<LeadFormDoc> | undefined) ??
  mongoose.model<LeadFormDoc, SoftDeleteModel<LeadFormDoc>>('LeadForm', schema);
