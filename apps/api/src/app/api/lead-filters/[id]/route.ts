import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseParams } from '../../../../lib/validation';
import { deleteSavedFilter } from '../../../../services/lead-filter.service';

export const dynamic = 'force-dynamic';

export const DELETE = authRoute<{ id: string }>(async ({ actor, params }) => {
  await deleteSavedFilter(actor, parseParams(params, IdParamsSchema).id);
  return null;
});
export const OPTIONS = preflight();
