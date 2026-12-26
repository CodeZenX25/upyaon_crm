import { IdParamsSchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseParams } from '../../../../../lib/validation';
import { getFormSnippets } from '../../../../../services/lead-form.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  getFormSnippets(actor, parseParams(params, IdParamsSchema).id),
);
export const OPTIONS = preflight();
