/** Per-form mapping of Meta questions to lead fields. */
import { Types } from 'mongoose';
import { META_FORM_FIELDS } from '@re-crm/shared';
import type { MetaForm, Paginated, UpdateMetaFormBody } from '@re-crm/shared';
import { requirePermission } from '../../lib/auth/rbac';
import type { Actor } from '../../lib/auth/rbac';
import { withTransaction } from '../../lib/db';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { buildListQuery } from '../../lib/list-query';
import type { ListQueryConfig } from '../../lib/list-query';
import { paginate } from '../../lib/paginate';
import { MetaFormModel } from '../../models/meta-form.model';
import type { MetaFormDoc } from '../../models/meta-form.model';
import { recordAudit } from '../audit.service';
import type { RequestMeta } from '../audit.service';
import type { GraphForm } from './graph';
import { guessFormMapping } from './map-lead';

const LIST: ListQueryConfig = {
  sortable: ['name', 'createdAt', 'updatedAt'],
  filterable: { reviewed: { type: 'boolean' }, pageId: { type: 'string' } },
  defaultSort: '-createdAt',
};
const MAX_QUESTIONS = 200;
type Row = MetaFormDoc & { _id: Types.ObjectId; updatedAt?: Date };

const toForm = (f: Row): MetaForm => ({
  id: String(f._id),
  formId: f.formId,
  pageId: f.pageId,
  name: f.name ?? null,
  questions: f.questions.map((q) => ({ key: q.key, label: q.label ?? null })),
  // Not reviewed: show what the importer currently guesses.
  mapping: f.reviewed ? f.mapping : guessFormMapping(f.questions.map((q) => q.key)),
  reviewed: f.reviewed,
  consentMarketing: f.consentMarketing,
  consentWhatsapp: f.consentWhatsapp,
  updatedAt: (f.updatedAt ?? new Date(0)).toISOString(),
});

export async function listMetaForms(
  actor: Actor,
  params: URLSearchParams,
): Promise<Paginated<MetaForm>> {
  requirePermission(actor, 'campaign:read');
  const page = await paginate<MetaFormDoc>(MetaFormModel, buildListQuery(params, LIST));
  return { ...page, items: (page.items as Row[]).map(toForm) };
}

/** Applies to leads that arrive from now on. */
export async function updateMetaForm(
  actor: Actor,
  id: string,
  body: UpdateMetaFormBody,
  meta: RequestMeta,
): Promise<MetaForm> {
  requirePermission(actor, 'campaign:manage');
  return withTransaction(async (tx) => {
    const form = await MetaFormModel.findById(id).session(tx.session);
    if (!form) throw new NotFoundError('Form not found');
    const known = new Set(form.questions.map((q) => q.key));
    const unknown = META_FORM_FIELDS.filter((f) => body.mapping[f] && !known.has(body.mapping[f]));
    if (unknown.length > 0)
      throw new ValidationError('The form has no such question', {
        details: unknown.map((f) => ({ path: `mapping.${f}`, code: 'unknown_question' })),
      });
    form.set({ ...body, reviewed: true, updatedBy: new Types.ObjectId(actor.id) });
    form.markModified('mapping');
    await form.save({ session: tx.session });
    await recordAudit(
      {
        action: 'meta.form_updated',
        actorId: actor.id,
        targetType: 'meta_form',
        targetId: form.formId,
        metadata: {
          fields: Object.keys(body.mapping),
          consentMarketing: body.consentMarketing,
          consentWhatsapp: body.consentWhatsapp,
        },
      },
      meta,
      tx.session,
    );
    return toForm(form as unknown as Row);
  });
}

/** Remember a form and any question not seen before. Never touches the mapping. */
export async function rememberForm(form: GraphForm, pageId: string): Promise<MetaFormDoc | null> {
  if (!/^\d{1,40}$/.test(form.id)) return null;
  const doc = await MetaFormModel.findOneAndUpdate(
    { formId: form.id },
    {
      $setOnInsert: { pageId },
      ...(form.name ? { $set: { name: form.name.slice(0, 200) } } : {}),
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  const known = new Set((doc?.questions ?? []).map((q) => q.key));
  for (const q of form.questions ?? []) {
    const key = q.key.trim().slice(0, 500);
    if (!key || known.has(key) || known.size >= MAX_QUESTIONS) continue;
    known.add(key);
    await MetaFormModel.updateOne(
      { formId: form.id, 'questions.key': { $ne: key } },
      { $push: { questions: { key, label: q.label?.slice(0, 500) ?? null } } },
    );
  }
  return doc as MetaFormDoc | null;
}
