import { BulkAssignBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { bulkAssign } from '../../../../services/lead-assign.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ req, actor, meta }) =>
  bulkAssign(actor, await parseBody(req, BulkAssignBodySchema), meta),
);
export const OPTIONS = preflight();
