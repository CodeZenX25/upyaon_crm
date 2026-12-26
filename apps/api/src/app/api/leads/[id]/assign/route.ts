import { AssignLeadBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { assignLead } from '../../../../../services/lead-assign.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  const body = await parseBody(req, AssignLeadBodySchema);
  return assignLead(actor, id, body.ownerId, meta);
});
export const OPTIONS = preflight();
