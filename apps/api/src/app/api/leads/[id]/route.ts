import { IdParamsSchema, UpdateLeadBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import { deleteLead, getLead, updateLead } from '../../../../services/lead.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  getLead(actor, parseParams(params, IdParamsSchema).id),
);
export const PATCH = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateLead(actor, id, await parseBody(req, UpdateLeadBodySchema), meta);
});
export const DELETE = authRoute<P>(async ({ actor, meta, params }) => {
  await deleteLead(actor, parseParams(params, IdParamsSchema).id, meta);
  return null;
});
export const OPTIONS = preflight();
