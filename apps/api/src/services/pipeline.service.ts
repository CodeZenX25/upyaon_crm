import { DEFAULT_PIPELINE, PipelineConfigSchema } from '@re-crm/shared';
import type { PipelineConfigBody } from '@re-crm/shared';
import { Types } from 'mongoose';
import { requirePermission } from '../lib/auth/rbac';
import type { Actor } from '../lib/auth/rbac';
import { logger } from '../lib/logger';
import { PipelineConfigModel } from '../models/lead-config.model';
import { recordAudit } from './audit.service';
import type { RequestMeta } from './audit.service';

const KEY = 'default';

/**
 * The live pipeline: what an admin saved, or the built-in default. A stored document that no longer
 * passes validation is ignored (and logged) rather than breaking every stage change.
 */
export async function getPipelineConfig(): Promise<PipelineConfigBody> {
  const doc = await PipelineConfigModel.findOne({ key: KEY }).lean();
  if (!doc) return DEFAULT_PIPELINE;
  const parsed = PipelineConfigSchema.safeParse({ stages: doc.stages });
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues.length }, 'stored pipeline config is invalid');
    return DEFAULT_PIPELINE;
  }
  return parsed.data;
}

export async function getPipeline(actor: Actor): Promise<PipelineConfigBody> {
  requirePermission(actor, 'lead:read');
  return getPipelineConfig();
}

export async function updatePipeline(
  actor: Actor,
  body: PipelineConfigBody,
  meta: RequestMeta,
): Promise<PipelineConfigBody> {
  requirePermission(actor, 'settings:manage');
  await PipelineConfigModel.updateOne(
    { key: KEY },
    { $set: { stages: body.stages, updatedBy: new Types.ObjectId(actor.id) } },
    { upsert: true },
  );
  await recordAudit(
    { action: 'pipeline.updated', actorId: actor.id, targetType: 'pipeline', targetId: KEY },
    meta,
  );
  return body;
}
