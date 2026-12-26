import { HoldUnitBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { holdUnit } from '../../../../../services/unit.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return holdUnit(actor, id, await parseBody(req, HoldUnitBodySchema), meta);
});
export const OPTIONS = preflight();
