import { ChangeStageBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { changeLeadStage } from '../../../../../services/lead-stage.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return changeLeadStage(actor, id, await parseBody(req, ChangeStageBodySchema), meta);
});
export const OPTIONS = preflight();
