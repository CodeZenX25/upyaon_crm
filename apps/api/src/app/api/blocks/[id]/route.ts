import { IdParamsSchema, UpdateBlockBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import { deleteBlock, updateBlock } from '../../../../services/block.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const PATCH = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateBlock(actor, id, await parseBody(req, UpdateBlockBodySchema), meta);
});
export const DELETE = authRoute<P>(async ({ actor, meta, params }) => {
  await deleteBlock(actor, parseParams(params, IdParamsSchema).id, meta);
  return null;
});
export const OPTIONS = preflight();
