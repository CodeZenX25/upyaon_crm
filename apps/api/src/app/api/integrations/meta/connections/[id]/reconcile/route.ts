import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../../../lib/handler';
import { authRoute } from '../../../../../../../lib/route';
import { parseParams } from '../../../../../../../lib/validation';
import { requestReconcile } from '../../../../../../../services/meta/connection.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(({ actor, meta, params }) =>
  requestReconcile(actor, parseParams(params, IdParamsSchema).id, meta),
);
export const OPTIONS = preflight();
