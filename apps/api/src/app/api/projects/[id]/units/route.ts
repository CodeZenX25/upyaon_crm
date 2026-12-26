import { CreateUnitBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight, reply } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { createUnit, listUnits } from '../../../../../services/unit.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ req, actor, params }) =>
  listUnits(actor, parseParams(params, IdParamsSchema).id, new URL(req.url).searchParams),
);
export const POST = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  const body = await parseBody(req, CreateUnitBodySchema);
  return reply(await createUnit(actor, id, body, meta), { status: 201 });
});
export const OPTIONS = preflight();
