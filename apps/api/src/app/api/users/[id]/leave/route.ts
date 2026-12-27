import { IdParamsSchema, SetLeaveBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { setLeave } from '../../../../../services/user.service';

export const dynamic = 'force-dynamic';

export const PUT = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return setLeave(actor, id, await parseBody(req, SetLeaveBodySchema), meta);
});
export const OPTIONS = preflight();
