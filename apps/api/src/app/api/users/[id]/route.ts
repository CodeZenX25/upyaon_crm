import { IdParamsSchema, UpdateUserBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import { getUser, updateUser } from '../../../../services/user.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  getUser(actor, parseParams(params, IdParamsSchema).id),
);
export const PATCH = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateUser(actor, id, await parseBody(req, UpdateUserBodySchema), meta);
});
export const OPTIONS = preflight();
