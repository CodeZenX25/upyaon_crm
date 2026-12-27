import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { LEAD_SOURCES } from '@re-crm/shared';
import type { LeadSource } from '@re-crm/shared';
import { createBaseSchema } from '../lib/base-schema';

/**
 * LeadAttribution: where a lead came from. One document per lead.
 * `firstTouch` never changes, `lastTouch` follows the newest touch, `touchpoints` is the history
 * (a duplicate submission appends one). Capped at MAX_TOUCHPOINTS, oldest dropped (firstTouch stays).
 * Indexes:
 *  - { leadId } UNIQUE
 *  - { 'firstTouch.campaignId' }, { 'lastTouch.campaignId' }: reporting by campaign
 *  - { 'firstTouch.adId' }, { 'firstTouch.adsetId' }, { 'firstTouch.formId' }: leads of one source
 *  - { 'lastTouch.fbclid' } partial: match a returning Meta click
 */
export const MAX_TOUCHPOINTS = 100;

export interface TouchDoc {
  at: Date;
  source: LeadSource;
  campaignId?: string;
  campaignName?: string;
  adsetId?: string;
  adsetName?: string;
  adId?: string;
  adName?: string;
  creativeId?: string;
  creativeName?: string;
  formId?: string;
  formName?: string;
  platform?: string;
  isOrganic?: boolean;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  fbclid?: string;
  fbc?: string;
  fbp?: string;
  landingPage?: string;
}

export interface LeadAttributionDoc {
  leadId: Types.ObjectId;
  firstTouch: TouchDoc | null;
  lastTouch: TouchDoc | null;
  touchpoints: TouchDoc[];
}

const str = (max: number) => ({ type: String, maxlength: max });
const touchSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    source: { type: String, enum: LEAD_SOURCES, required: true },
    campaignId: str(100),
    campaignName: str(200),
    adsetId: str(100),
    adsetName: str(200),
    adId: str(100),
    adName: str(200),
    creativeId: str(100),
    creativeName: str(200),
    formId: str(100),
    formName: str(200),
    platform: str(50),
    isOrganic: { type: Boolean },
    utmSource: str(200),
    utmMedium: str(200),
    utmCampaign: str(200),
    utmTerm: str(200),
    utmContent: str(200),
    fbclid: str(500),
    fbc: str(500),
    fbp: str(500),
    landingPage: str(2000),
  },
  { _id: false },
);

const schema = createBaseSchema<LeadAttributionDoc>(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    firstTouch: { type: touchSchema, default: null },
    lastTouch: { type: touchSchema, default: null },
    touchpoints: { type: [touchSchema], default: [] },
  },
  { collection: 'leadattributions' },
);
schema.index({ leadId: 1 }, { unique: true });
schema.index({ 'firstTouch.campaignId': 1 });
schema.index({ 'lastTouch.campaignId': 1 });
schema.index({ 'firstTouch.adId': 1 });
schema.index({ 'firstTouch.adsetId': 1 });
schema.index({ 'firstTouch.formId': 1 });
schema.index(
  { 'lastTouch.fbclid': 1 },
  { partialFilterExpression: { 'lastTouch.fbclid': { $type: 'string' } } },
);

export const LeadAttributionModel =
  (mongoose.models.LeadAttribution as mongoose.Model<LeadAttributionDoc> | undefined) ??
  mongoose.model<LeadAttributionDoc>('LeadAttribution', schema);
