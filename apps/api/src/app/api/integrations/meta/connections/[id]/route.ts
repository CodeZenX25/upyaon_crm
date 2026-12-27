import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../../lib/handler';
import { authRoute } from '../../../../../../lib/route';
import { parseParams } from '../../../../../../lib/validation';
import { disconnectPage } from '../../../../../../services/meta/connection.service';

export const dynamic = 'force-dynamic';

export const DELETE = authRoute<{ id: string }>(async ({ actor, meta, params }) => {
  await disconnectPage(actor, parseParams(params, IdParamsSchema).id, meta);
  return null;
});
export const OPTIONS = preflight();
