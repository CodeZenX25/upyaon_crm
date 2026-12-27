import { IdParamsSchema, UpdateSourceRuleBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import { deleteSourceRule, updateSourceRule } from '../../../../services/source-rule.service';

export const dynamic = 'force-dynamic';

export const PATCH = authRoute<{ id: string }>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateSourceRule(actor, id, await parseBody(req, UpdateSourceRuleBodySchema), meta);
});
export const DELETE = authRoute<{ id: string }>(({ actor, meta, params }) =>
  deleteSourceRule(actor, parseParams(params, IdParamsSchema).id, meta),
);
export const OPTIONS = preflight();
