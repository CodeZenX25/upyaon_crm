import { IdParamsSchema, UpdateMetaFormBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../../../lib/handler';
import { authRoute } from '../../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../../lib/validation';
import { updateMetaForm } from '../../../../../../services/meta/form.service';

export const dynamic = 'force-dynamic';

export const PUT = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateMetaForm(actor, id, await parseBody(req, UpdateMetaFormBodySchema), meta);
});
export const OPTIONS = preflight();
