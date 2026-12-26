import { ChangeUnitStatusBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { changeUnitStatus } from '../../../../../services/unit.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return changeUnitStatus(actor, id, await parseBody(req, ChangeUnitStatusBodySchema), meta);
});
export const OPTIONS = preflight();
