import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import type { MetaFormMapping } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * MetaForm: how the questions of one Meta lead form fill lead fields. Created by itself when a form
 * is first seen; until someone reviews it the mapping is guessed for every lead.
 * Indexes: { formId } UNIQUE.
 */
export interface MetaFormDoc {
  formId: string;
  pageId: string;
  name: string | null;
  questions: Array<{ key: string; label: string | null }>;
  /** lead field -> question key */
  mapping: MetaFormMapping;
  reviewed: boolean;
  consentMarketing: boolean;
  consentWhatsapp: boolean;
  updatedBy: Types.ObjectId | null;
}

const schema = createBaseSchema<MetaFormDoc>(
  {
    formId: { type: String, required: true, match: /^\d{1,40}$/ },
    pageId: { type: String, required: true, match: /^\d{1,40}$/ },
    name: { type: String, default: null, maxlength: 200 },
    questions: {
      type: [
        new mongoose.Schema(
          { key: { type: String, required: true, maxlength: 500 }, label: { type: String } },
          { _id: false },
        ),
      ],
      default: [],
    },
    mapping: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    reviewed: { type: Boolean, default: false },
    consentMarketing: { type: Boolean, default: false },
    consentWhatsapp: { type: Boolean, default: false },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { collection: 'metaforms', minimize: false },
);
schema.index({ formId: 1 }, { unique: true });

export const MetaFormModel =
  (mongoose.models.MetaForm as mongoose.Model<MetaFormDoc> | undefined) ??
  mongoose.model<MetaFormDoc>('MetaForm', schema);
