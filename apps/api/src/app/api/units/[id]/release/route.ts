import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseParams } from '../../../../../lib/validation';
import { releaseUnit } from '../../../../../services/unit.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute<{ id: string }>(({ actor, meta, params }) =>
  releaseUnit(actor, parseParams(params, IdParamsSchema).id, meta),
);
export const OPTIONS = preflight();
