import { IdParamsSchema, MergeLeadsBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { mergeLeads } from '../../../../../services/lead-merge';

export const dynamic = 'force-dynamic';

/** Merge `sourceId` INTO the lead in the path (the survivor). */
export const POST = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  const body = await parseBody(req, MergeLeadsBodySchema);
  return mergeLeads(actor, id, body.sourceId, meta);
});
export const OPTIONS = preflight();
