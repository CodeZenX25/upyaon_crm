import { AssignTeamBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { assignTeam } from '../../../../../services/user.service';

export const dynamic = 'force-dynamic';

export const PUT = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return assignTeam(actor, id, await parseBody(req, AssignTeamBodySchema), meta);
});
export const OPTIONS = preflight();
