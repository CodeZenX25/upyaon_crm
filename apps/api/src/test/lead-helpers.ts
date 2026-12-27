import type { Types } from 'mongoose';
import type { CreateLeadInput, LeadSource, LeadStage, Role } from '@re-crm/shared';
import { CreateLeadBodySchema } from '@re-crm/shared';
import type { Actor } from '../lib/auth/rbac';
import { LeadActivityModel } from '../models/lead-activity.model';
import { LeadAttributionModel } from '../models/lead-attribution.model';
import { LeadFilterModel } from '../models/lead-filter.model';
import {
  AssignmentConfigModel,
  AssignmentCounterModel,
  PipelineConfigModel,
} from '../models/lead-config.model';
import { AssignmentRuleModel } from '../models/assignment-rule.model';
import { NotificationModel } from '../models/notification.model';
import { LeadFormModel } from '../models/lead-form.model';
import { LeadFormSubmissionModel } from '../models/lead-form-submission.model';
import { LeadImportBatchModel } from '../models/lead-import-batch.model';
import { LeadImportTemplateModel } from '../models/lead-import-template.model';
import { LeadModel } from '../models/lead.model';
import { MetaConnectionModel } from '../models/meta-connection.model';
import { MetaFormModel } from '../models/meta-form.model';
import { MetaSyncRunModel } from '../models/meta-sync-run.model';
import { WebhookEventModel } from '../models/webhook-event.model';
import { OutboxEventModel } from '../models/outbox-event.model';
import { StageHistoryModel } from '../models/stage-history.model';
import { actorOf, clearAuthData, initModels, makeUser } from './auth-helpers';

export async function initLeadModels(): Promise<void> {
  await initModels();
  await Promise.all(
    [
      LeadModel,
      LeadAttributionModel,
      LeadActivityModel,
      StageHistoryModel,
      LeadFilterModel,
      PipelineConfigModel,
      AssignmentConfigModel,
      AssignmentCounterModel,
      OutboxEventModel,
      LeadFormModel,
      LeadFormSubmissionModel,
      LeadImportBatchModel,
      LeadImportTemplateModel,
      MetaConnectionModel,
      MetaFormModel,
      MetaSyncRunModel,
      WebhookEventModel,
      AssignmentRuleModel,
      NotificationModel,
    ].map((m) => m.init()),
  );
}

export async function clearLeadData(): Promise<void> {
  await Promise.all([
    clearAuthData(),
    LeadModel.collection.deleteMany({}),
    LeadAttributionModel.collection.deleteMany({}),
    LeadActivityModel.collection.deleteMany({}),
    StageHistoryModel.collection.deleteMany({}),
    LeadFilterModel.collection.deleteMany({}),
    PipelineConfigModel.collection.deleteMany({}),
    AssignmentConfigModel.collection.deleteMany({}),
    AssignmentCounterModel.collection.deleteMany({}),
    OutboxEventModel.collection.deleteMany({}),
    LeadFormModel.collection.deleteMany({}),
    LeadFormSubmissionModel.collection.deleteMany({}),
    LeadImportBatchModel.collection.deleteMany({}),
    LeadImportTemplateModel.collection.deleteMany({}),
    MetaConnectionModel.collection.deleteMany({}),
    MetaFormModel.collection.deleteMany({}),
    MetaSyncRunModel.collection.deleteMany({}),
    WebhookEventModel.collection.deleteMany({}),
    AssignmentRuleModel.collection.deleteMany({}),
    NotificationModel.collection.deleteMany({}),
  ]);
}

export interface TestActor {
  actor: Actor;
  id: string;
  oid: Types.ObjectId;
}

export async function makeActor(
  roles: Role[],
  teamId: Types.ObjectId | null = null,
): Promise<TestActor> {
  const user = await makeUser({ roles, teamId });
  return { actor: actorOf(user), id: String(user._id), oid: user._id };
}

let phoneCounter = 0;
/** A valid Bangladesh number, different on every call (7919 is coprime with 9,000,000: no repeats). */
export function nextPhone(): string {
  phoneCounter += 1;
  return `0171${String(((phoneCounter * 7919 + 3_141_593) % 9_000_000) + 1_000_000)}`;
}

export const leadInput = (over: Partial<CreateLeadInput> = {}) =>
  CreateLeadBodySchema.parse({ name: 'Test Lead', phones: [nextPhone()], ...over });

/** Insert a lead directly (bypasses the service), for arranging test data. */
export async function insertLead(
  over: Partial<{
    name: string;
    phone: string;
    stage: LeadStage;
    ownerId: Types.ObjectId | null;
    teamId: Types.ObjectId | null;
    createdBy: Types.ObjectId | null;
    source: LeadSource;
    tags: string[];
    createdAt: Date;
  }> = {},
) {
  const phone = over.phone ?? nextPhone();
  const e164 = phone.startsWith('+') ? phone : `+880${phone.slice(1)}`;
  const lead = await LeadModel.create({
    name: over.name ?? 'Seeded Lead',
    nameKey: (over.name ?? 'Seeded Lead').toLowerCase(),
    phones: [{ e164, primary: true, suspicious: false, verified: false }],
    primaryPhone: e164,
    phoneKeys: [e164],
    source: over.source ?? 'manual',
    stage: over.stage ?? 'new',
    stageEnteredAt: new Date(),
    ownerId: over.ownerId ?? null,
    teamId: over.teamId ?? null,
    createdBy: over.createdBy ?? null,
    tags: over.tags ?? [],
    ...(over.createdAt ? { createdAt: over.createdAt } : {}),
  });
  await LeadAttributionModel.create({
    leadId: lead._id,
    firstTouch: null,
    lastTouch: null,
    touchpoints: [],
  });
  return lead;
}
