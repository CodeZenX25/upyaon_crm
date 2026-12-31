import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import {
  LEAD_ANSWER_FIELDS,
  LEAD_PURPOSES,
  LEAD_SOURCES,
  LEAD_STAGES,
  LEAD_TIMELINES,
  LOST_REASONS,
  PAYMENT_MODES,
} from '@re-crm/shared';
import type {
  LeadExtraAnswer,
  LeadPurpose,
  LeadSource,
  LeadStage,
  LeadTimeline,
  LostReason,
  PaymentMode,
} from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * Lead. The central record of the CRM. Soft deleted (a deleted lead frees its phone number).
 *
 * Phones: `phones` is the full list (one is primary). `primaryPhone` repeats the primary number so a
 * UNIQUE index can guard it, and `phoneKeys` repeats every number so one indexed query finds a
 * duplicate on any of them. A merged lead keeps its phones for history but has `primaryPhone: null`
 * and `mergedInto` set, so it no longer blocks the number.
 *
 * Indexes (see docs/lead-domain.md):
 *  - { primaryPhone } UNIQUE, partial (string phone, not deleted): the dedupe guard
 *  - { phoneKeys }: duplicate lookup on any number
 *  - { nameKey }: name prefix search
 *  - { emails }: exact email search
 *  - { ownerId, createdAt: -1 }, { teamId, createdAt: -1 }: list screens by scope
 *  - { stage, createdAt: -1 }, { source, createdAt: -1 }: board and source filters
 *  - { ownerId, nextFollowUpAt }: "my follow-ups due"
 *  - { createdBy }: a creator keeps seeing the leads they entered
 *  - { importBatchId } partial: the leads one CSV import created
 *  - { metaLeadId } UNIQUE, sparse: one lead per Meta lead id, deleted leads included
 *  - { importKeys }: recognise rows of a file that was imported before
 *  - { projectInterestIds }: leads interested in a project
 *  - { mergedInto } partial: find what was merged into a lead
 */
export interface LeadPhone {
  e164: string;
  primary: boolean;
  suspicious: boolean;
  verified: boolean;
}

export interface LeadDoc extends SoftDeleteFields {
  name: string;
  nameKey: string;
  phones: LeadPhone[];
  primaryPhone: string | null;
  phoneKeys: string[];
  emails: string[];
  source: LeadSource;
  sourceDetail: string | null;
  stage: LeadStage;
  stageEnteredAt: Date;
  score: number;
  ownerId: Types.ObjectId | null;
  teamId: Types.ObjectId | null;
  projectInterestIds: Types.ObjectId[];
  budgetMin: number | null;
  budgetMax: number | null;
  locationPreference: string | null;
  flatSize: number | null;
  purpose: LeadPurpose | null;
  timeline: LeadTimeline | null;
  paymentMode: PaymentMode | null;
  tags: string[];
  consent: {
    marketing: boolean;
    whatsapp: boolean;
    timestamp: Date | null;
    source: string | null;
    /** The Meta form it was given on. */
    formId: string | null;
  };
  phoneVerified: boolean;
  lostReason: LostReason | null;
  nextFollowUpAt: Date | null;
  firstContactedAt: Date | null;
  lastActivityAt: Date | null;
  assignedAt: Date | null;
  mergedInto: Types.ObjectId | null;
  mergedAt: Date | null;
  duplicateCount: number;
  createdBy: Types.ObjectId | null;
  /** The CSV import that created this lead, if any. */
  importBatchId: Types.ObjectId | null;
  /** Meta's lead id. Absent (not null) when unknown, so the sparse unique index works. */
  metaLeadId?: string;
  /** One key per imported row that created or updated this lead ("meta:<id>" or "row:<hash>"). */
  importKeys: string[];
  /** Columns of an imported file that are not lead fields, by header. */
  customFields: Record<string, string>;
  /** Answers of Meta lead forms: cleaned text next to Meta's raw key and value. */
  extraAnswers: LeadExtraAnswer[];
}

const objectId = mongoose.Schema.Types.ObjectId;

const leadSchema = createSoftDeleteSchema<LeadDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    nameKey: { type: String, required: true, maxlength: 120 },
    phones: {
      type: [
        new mongoose.Schema(
          {
            e164: { type: String, required: true, match: /^\+[1-9]\d{7,14}$/ },
            primary: { type: Boolean, required: true },
            suspicious: { type: Boolean, default: false },
            verified: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      validate: [(v: unknown[]) => v.length <= 10, 'too many phones'],
    },
    primaryPhone: { type: String, default: null, match: /^\+[1-9]\d{7,14}$/ },
    phoneKeys: { type: [String], default: [] },
    emails: { type: [String], default: [] },
    source: { type: String, enum: LEAD_SOURCES, required: true },
    sourceDetail: { type: String, default: null, maxlength: 200 },
    stage: { type: String, enum: LEAD_STAGES, required: true, default: 'new' },
    stageEnteredAt: { type: Date, required: true, default: () => new Date() },
    score: { type: Number, default: 0, min: 0, max: 100 },
    ownerId: { type: objectId, default: null },
    teamId: { type: objectId, default: null },
    projectInterestIds: { type: [objectId], default: [] },
    budgetMin: { type: Number, default: null, min: 0 },
    budgetMax: { type: Number, default: null, min: 0 },
    locationPreference: { type: String, default: null, maxlength: 200 },
    flatSize: { type: Number, default: null, min: 0 },
    purpose: { type: String, enum: [...LEAD_PURPOSES, null], default: null },
    timeline: { type: String, enum: [...LEAD_TIMELINES, null], default: null },
    paymentMode: { type: String, enum: [...PAYMENT_MODES, null], default: null },
    tags: { type: [String], default: [] },
    consent: {
      marketing: { type: Boolean, default: false },
      whatsapp: { type: Boolean, default: false },
      timestamp: { type: Date, default: null },
      source: { type: String, default: null, maxlength: 100 },
      formId: { type: String, default: null, maxlength: 100 },
    },
    phoneVerified: { type: Boolean, default: false },
    lostReason: { type: String, enum: [...LOST_REASONS, null], default: null },
    nextFollowUpAt: { type: Date, default: null },
    firstContactedAt: { type: Date, default: null },
    lastActivityAt: { type: Date, default: null },
    assignedAt: { type: Date, default: null },
    mergedInto: { type: objectId, default: null },
    mergedAt: { type: Date, default: null },
    duplicateCount: { type: Number, default: 0, min: 0 },
    createdBy: { type: objectId, default: null },
    importBatchId: { type: objectId, default: null },
    metaLeadId: { type: String, maxlength: 100 },
    importKeys: { type: [String], default: [] },
    customFields: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    extraAnswers: {
      type: [
        new mongoose.Schema(
          {
            key: { type: String, required: true },
            rawValue: { type: String, required: true },
            label: { type: String, default: '' },
            value: { type: String, default: '' },
            field: { type: String, enum: [...LEAD_ANSWER_FIELDS, null], default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { collection: 'leads' },
);

leadSchema.index(
  { primaryPhone: 1 },
  {
    unique: true,
    partialFilterExpression: { primaryPhone: { $type: 'string' }, deletedAt: { $type: 'null' } },
  },
);
leadSchema.index({ phoneKeys: 1 });
leadSchema.index({ nameKey: 1 });
leadSchema.index({ emails: 1 });
leadSchema.index({ ownerId: 1, createdAt: -1 });
leadSchema.index({ teamId: 1, createdAt: -1 });
leadSchema.index({ stage: 1, createdAt: -1 });
leadSchema.index({ source: 1, createdAt: -1 });
leadSchema.index({ ownerId: 1, nextFollowUpAt: 1 });
leadSchema.index({ createdBy: 1 });
leadSchema.index(
  { importBatchId: 1 },
  { partialFilterExpression: { importBatchId: { $type: 'objectId' } } },
);
leadSchema.index({ metaLeadId: 1 }, { unique: true, sparse: true });
leadSchema.index({ importKeys: 1 });
leadSchema.index({ projectInterestIds: 1 });
leadSchema.index(
  { mergedInto: 1 },
  { partialFilterExpression: { mergedInto: { $type: 'objectId' } } },
);

export const LeadModel =
  (mongoose.models.Lead as SoftDeleteModel<LeadDoc> | undefined) ??
  mongoose.model<LeadDoc, SoftDeleteModel<LeadDoc>>('Lead', leadSchema);
