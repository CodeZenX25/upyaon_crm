import { z } from 'zod';
import { ObjectIdSchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseQuery } from '../../../../lib/validation';
import { getInventoryStats } from '../../../../services/inventory-stats.service';

export const dynamic = 'force-dynamic';

const QuerySchema = z.object({ projectId: ObjectIdSchema.optional() });

export const GET = authRoute(({ req, actor }) =>
  getInventoryStats(actor, parseQuery(req, QuerySchema).projectId),
);
export const OPTIONS = preflight();
