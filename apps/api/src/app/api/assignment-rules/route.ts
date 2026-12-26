import { AssignmentConfigSchema } from '@re-crm/shared';
import { preflight } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { getAssignmentRules, updateAssignmentRules } from '../../../services/assignment.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ actor }) => getAssignmentRules(actor));
export const PUT = authRoute(async ({ req, actor, meta }) =>
  updateAssignmentRules(actor, await parseBody(req, AssignmentConfigSchema), meta),
);
export const OPTIONS = preflight();
