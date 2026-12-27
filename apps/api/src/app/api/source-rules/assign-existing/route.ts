import { AssignExistingBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { assignExistingLeads } from '../../../../services/source-report.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ req, actor, meta }) =>
  assignExistingLeads(actor, await parseBody(req, AssignExistingBodySchema), meta),
);
export const OPTIONS = preflight();
