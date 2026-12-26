import { CreateBlockBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight, reply } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { createBlock, listBlocks } from '../../../../../services/block.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  listBlocks(actor, parseParams(params, IdParamsSchema).id),
);
export const POST = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  const body = await parseBody(req, CreateBlockBodySchema);
  return reply(await createBlock(actor, id, body, meta), { status: 201 });
});
export const OPTIONS = preflight();
