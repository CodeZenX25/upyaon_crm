import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseParams } from '../../../../../lib/validation';
import { deactivateUser } from '../../../../../services/user.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(({ actor, meta, params }) =>
  deactivateUser(actor, parseParams(params, IdParamsSchema).id, meta),
);
export const OPTIONS = preflight();
