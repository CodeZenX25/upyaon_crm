import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { META_CONNECTION_STATUSES } from '@re-crm/shared';
import { createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteFields, SoftDeleteModel } from '../lib/base-schema';

/**
 * MetaConnection: one Facebook page whose leads the CRM reads. Soft deleted (the token is wiped).
 * `accessTokenEnc` is encrypted (lib/secret-box) and never selected by default.
 * `nextReconcileAt` / `nextTokenCheckAt` are the schedule: a worker claims due work by moving them
 * into the future, so several workers never do the same run.
 * Indexes:
 *  - { pageId } UNIQUE, partial (not deleted)
 *  - { nextReconcileAt }, { nextTokenCheckAt }: due work
 */
export type TokenAlertLevel = 'soon' | 'urgent' | 'invalid';

export interface MetaConnectionDoc extends SoftDeleteFields {
  pageId: string;
  pageName: string | null;
  appId: string;
  accessTokenEnc: string;
  tokenSetAt: Date;
  status: (typeof META_CONNECTION_STATUSES)[number];
  /** null = does not expire. */
  tokenExpiresAt: Date | null;
  tokenCheckedAt: Date | null;
  scopes: string[];
  /** The last alert sent for this token, so each level is announced once. */
  alertLevel: TokenAlertLevel | null;
  webhookSubscribed: boolean;
  /** Start of the last completed reconciliation. */
  lastReconciledAt: Date | null;
  nextReconcileAt: Date;
  nextTokenCheckAt: Date;
  connectedBy: Types.ObjectId;
}

const schema = createSoftDeleteSchema<MetaConnectionDoc>(
  {
    pageId: { type: String, required: true, match: /^\d{1,40}$/ },
    pageName: { type: String, default: null, maxlength: 200 },
    appId: { type: String, required: true, match: /^\d{1,40}$/ },
    accessTokenEnc: { type: String, default: '', select: false },
    tokenSetAt: { type: Date, required: true },
    status: { type: String, enum: META_CONNECTION_STATUSES, required: true },
    tokenExpiresAt: { type: Date, default: null },
    tokenCheckedAt: { type: Date, default: null },
    scopes: { type: [String], default: [] },
    alertLevel: { type: String, enum: ['soon', 'urgent', 'invalid', null], default: null },
    webhookSubscribed: { type: Boolean, default: false },
    lastReconciledAt: { type: Date, default: null },
    nextReconcileAt: { type: Date, required: true },
    nextTokenCheckAt: { type: Date, required: true },
    connectedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { collection: 'metaconnections' },
);
schema.index(
  { pageId: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
schema.index({ nextReconcileAt: 1 });
schema.index({ nextTokenCheckAt: 1 });

export const MetaConnectionModel =
  (mongoose.models.MetaConnection as SoftDeleteModel<MetaConnectionDoc> | undefined) ??
  mongoose.model<MetaConnectionDoc, SoftDeleteModel<MetaConnectionDoc>>('MetaConnection', schema);
