import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import {
  EMBED_SCRIPT_SOURCE,
  ERROR_CODES,
  buildEmbedSnippet,
  buildHtmlSnippet,
} from '@re-crm/shared';
import type {
  FormSnippets,
  LeadForm,
  LeadFormBody,
  Paginated,
  PublicFormConfig,
  UpdateLeadFormBody,
} from '@re-crm/shared';
import { getConfig } from '../config';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { withTransaction } from '../lib/db';
import { NotFoundError, ValidationError } from '../lib/errors';
import { buildListQuery } from '../lib/list-query';
import type { ListQueryConfig } from '../lib/list-query';
import { paginate } from '../lib/paginate';
import { LeadFormModel } from '../models/lead-form.model';
import type { LeadFormDoc } from '../models/lead-form.model';
import { ProjectModel } from '../models/project.model';
import { UserModel } from '../models/user.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';

export const LEAD_FORM_LIST_CONFIG: ListQueryConfig = {
  sortable: ['createdAt', 'name', 'status', 'submissionCount'],
  filterable: {
    status: { type: 'enum', values: ['active', 'paused'] },
    projectId: { type: 'objectId' },
  },
  defaultSort: '-createdAt',
};

type FormRow = LeadFormDoc & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date };
const oid = (id: string) => new Types.ObjectId(id);
const target = (id: string) => ({ targetType: 'leadform', targetId: id });

/** Unguessable public id: 128 random bits, URL-safe, fixed length (22 chars after the prefix). */
export const generateFormKey = (): string => `lf_${randomBytes(16).toString('base64url')}`;

export function toLeadForm(doc: FormRow): LeadForm {
  return {
    id: String(doc._id),
    formKey: doc.formKey,
    name: doc.name,
    status: doc.status,
    projectId: doc.projectId ? String(doc.projectId) : null,
    fields: doc.fields.map((f) => ({ key: f.key, label: f.label, required: f.required })),
    consentText: doc.consentText,
    consentWhatsapp: doc.consentWhatsapp,
    thankYouMessage: doc.thankYouMessage,
    thankYouUrl: doc.thankYouUrl ?? null,
    assignment: doc.assignment
      ? { strategy: doc.assignment.strategy, agentIds: doc.assignment.agentIds.map(String) }
      : null,
    allowedOrigins: [...doc.allowedOrigins],
    captchaRequired: doc.captchaRequired,
    submissionCount: doc.submissionCount,
    lastSubmissionAt: doc.lastSubmissionAt ? doc.lastSubmissionAt.toISOString() : null,
    createdAt: (doc.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (doc.updatedAt ?? new Date(0)).toISOString(),
  };
}

export function toPublicConfig(doc: FormRow): PublicFormConfig {
  return {
    formKey: doc.formKey,
    name: doc.name,
    fields: doc.fields.map((f) => ({ key: f.key, label: f.label, required: f.required })),
    consentText: doc.consentText,
    thankYouMessage: doc.thankYouMessage,
    captchaRequired: doc.captchaRequired,
  };
}

async function assertProject(id: string | null): Promise<void> {
  if (id && !(await ProjectModel.exists({ _id: oid(id) })))
    throw new ValidationError('Project not found', {
      details: [{ path: 'projectId', code: 'not_found' }],
    });
}

/** Every agent a form assigns to must be an active agent or sales manager. */
async function assertAgents(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const ok = await UserModel.countDocuments({
    _id: { $in: ids.map(oid) },
    status: 'active',
    roles: { $in: ['AGENT', 'SALES_MANAGER'] },
  });
  if (ok !== new Set(ids).size)
    throw new ValidationError('That person cannot be given leads', {
      code: ERROR_CODES.INVALID_ASSIGNEE,
      details: [{ path: 'assignment.agentIds', code: 'invalid' }],
    });
}

function toDoc(input: LeadFormBody | UpdateLeadFormBody): Partial<LeadFormDoc> {
  const doc: Partial<LeadFormDoc> = {};
  if (input.name !== undefined) doc.name = input.name;
  if (input.status !== undefined) doc.status = input.status;
  if (input.projectId !== undefined) doc.projectId = input.projectId ? oid(input.projectId) : null;
  if (input.fields !== undefined) doc.fields = input.fields;
  if (input.consentText !== undefined) doc.consentText = input.consentText;
  if (input.consentWhatsapp !== undefined) doc.consentWhatsapp = input.consentWhatsapp;
  if (input.thankYouMessage !== undefined) doc.thankYouMessage = input.thankYouMessage;
  if (input.thankYouUrl !== undefined) doc.thankYouUrl = input.thankYouUrl;
  if (input.assignment !== undefined)
    doc.assignment = input.assignment
      ? { strategy: input.assignment.strategy, agentIds: input.assignment.agentIds.map(oid) }
      : null;
  if (input.allowedOrigins !== undefined) doc.allowedOrigins = input.allowedOrigins;
  if (input.captchaRequired !== undefined) doc.captchaRequired = input.captchaRequired;
  return doc;
}

export async function listLeadForms(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<LeadForm>> {
  requirePermission(actor, 'campaign:read');
  const query = buildListQuery(params, LEAD_FORM_LIST_CONFIG);
  const page = await paginate<LeadFormDoc>(LeadFormModel, query);
  return { ...page, items: (page.items as FormRow[]).map(toLeadForm) };
}

export async function getLeadForm(actor: Actor, id: string): Promise<LeadForm> {
  requirePermission(actor, 'campaign:read');
  const form = await LeadFormModel.findById(id);
  if (!form) throw new NotFoundError('Form not found');
  return toLeadForm(form);
}

export async function createLeadForm(
  actor: Actor,
  input: LeadFormBody,
  meta: RequestMeta,
): Promise<LeadForm> {
  requirePermission(actor, 'campaign:manage');
  await assertProject(input.projectId);
  await assertAgents(input.assignment?.agentIds ?? []);
  return withTransaction(async (tx) => {
    const [form] = await LeadFormModel.create(
      [{ ...toDoc(input), formKey: generateFormKey(), createdBy: oid(actor.id) }],
      { session: tx.session, ordered: true },
    );
    if (!form) throw new Error('form not created');
    await recordAudit(
      {
        action: 'leadform.created',
        actorId: actor.id,
        ...target(String(form._id)),
        metadata: { origins: input.allowedOrigins.length, captcha: input.captchaRequired },
      },
      meta,
      tx.session,
    );
    return toLeadForm(form);
  });
}

export async function updateLeadForm(
  actor: Actor,
  id: string,
  input: UpdateLeadFormBody,
  meta: RequestMeta,
): Promise<LeadForm> {
  requirePermission(actor, 'campaign:manage');
  if (input.projectId !== undefined) await assertProject(input.projectId);
  if (input.assignment !== undefined) await assertAgents(input.assignment?.agentIds ?? []);
  return withTransaction(async (tx) => {
    const form = await LeadFormModel.findOneAndUpdate(
      { _id: oid(id) },
      { $set: { ...toDoc(input), updatedBy: oid(actor.id) } },
      { returnDocument: 'after', runValidators: true, session: tx.session },
    );
    if (!form) throw new NotFoundError('Form not found');
    await recordAudit(
      {
        action: 'leadform.updated',
        actorId: actor.id,
        ...target(id),
        metadata: { fields: Object.keys(input) },
      },
      meta,
      tx.session,
    );
    return toLeadForm(form);
  });
}

/** Soft delete: the form stops accepting submissions at once; its leads and attribution stay. */
export async function deleteLeadForm(actor: Actor, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(actor, 'campaign:manage');
  await withTransaction(async (tx) => {
    const res = await LeadFormModel.updateOne(
      { _id: oid(id) },
      { $set: { deletedAt: new Date(), deletedBy: oid(actor.id) } },
      { session: tx.session },
    );
    if (res.matchedCount === 0) throw new NotFoundError('Form not found');
    await recordAudit(
      { action: 'leadform.deleted', actorId: actor.id, ...target(id) },
      meta,
      tx.session,
    );
  });
}

export async function getFormSnippets(actor: Actor, id: string): Promise<FormSnippets> {
  requirePermission(actor, 'campaign:read');
  const form = await LeadFormModel.findById(id);
  if (!form) throw new NotFoundError('Form not found');
  const base = getConfig().PUBLIC_API_URL.replace(/\/+$/, '');
  const endpoint = `${base}/api/public/leads/${form.formKey}`;
  const scriptUrl = `${base}/api/public/forms/embed.js`;
  const snippetForm = {
    formKey: form.formKey,
    name: form.name,
    fields: form.fields,
    consentText: form.consentText,
  };
  return {
    endpoint,
    scriptUrl,
    html: buildHtmlSnippet(snippetForm, endpoint),
    embed: buildEmbedSnippet(snippetForm, scriptUrl, base),
  };
}

/** Public lookup by key. Deleted forms are invisible (the soft-delete plugin filters them). */
export async function findFormByKey(formKey: string) {
  return LeadFormModel.findOne({ formKey });
}

export const EMBED_SCRIPT = EMBED_SCRIPT_SOURCE;
