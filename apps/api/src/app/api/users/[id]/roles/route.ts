import { AssignRolesBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { assignRoles } from '../../../../../services/user.service';

export const dynamic = 'force-dynamic';

export const PUT = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return assignRoles(actor, id, await parseBody(req, AssignRolesBodySchema), meta);
});
export const OPTIONS = preflight();
