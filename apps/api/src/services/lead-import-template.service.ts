import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { headerSignature } from '@re-crm/shared';
import type { LeadImportBody, LeadImportTemplate } from '@re-crm/shared';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { logger } from '../lib/logger';
import { LeadImportTemplateModel } from '../models/lead-import-template.model';

const hashOf = (headers: readonly string[]) =>
  createHash('sha256').update(headerSignature(headers)).digest('hex');

export async function matchImportTemplate(
  actor: Actor,
  headers: string[],
): Promise<{ template: LeadImportTemplate | null }> {
  requirePermission(actor, 'lead:import');
  const doc = await LeadImportTemplateModel.findOne({ signature: hashOf(headers) }).lean();
  if (!doc) return { template: null };
  return {
    template: {
      mapping: doc.mapping,
      statusMap: doc.statusMap as LeadImportTemplate['statusMap'],
      source: doc.source,
      duplicates: doc.duplicates,
      consentSource: doc.consentSource ?? null,
      updatedAt: ((doc as { updatedAt?: Date }).updatedAt ?? new Date(0)).toISOString(),
    },
  };
}

/** Called after a successful import. A failure here must never fail the import itself. */
export async function saveImportTemplate(
  actorId: string,
  headers: readonly string[],
  body: LeadImportBody,
): Promise<void> {
  try {
    await LeadImportTemplateModel.updateOne(
      { signature: hashOf(headers) },
      {
        $set: {
          mapping: body.mapping,
          statusMap: body.statusMap,
          source: body.source,
          duplicates: body.duplicates,
          consentSource: body.consent?.source ?? null,
          updatedBy: new Types.ObjectId(actorId),
        },
      },
      { upsert: true },
    );
  } catch (err) {
    logger.warn({ err: String(err) }, 'could not save the import mapping template');
  }
}
