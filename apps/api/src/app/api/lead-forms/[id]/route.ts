import { IdParamsSchema, UpdateLeadFormBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import {
  deleteLeadForm,
  getLeadForm,
  updateLeadForm,
} from '../../../../services/lead-form.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  getLeadForm(actor, parseParams(params, IdParamsSchema).id),
);
export const PATCH = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateLeadForm(actor, id, await parseBody(req, UpdateLeadFormBodySchema), meta);
});
export const DELETE = authRoute<P>(async ({ actor, meta, params }) => {
  await deleteLeadForm(actor, parseParams(params, IdParamsSchema).id, meta);
  return null;
});
export const OPTIONS = preflight();
