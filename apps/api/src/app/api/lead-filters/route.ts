import { SavedFilterBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createSavedFilter, listSavedFilters } from '../../../services/lead-filter.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ actor }) => listSavedFilters(actor));
export const POST = authRoute(async ({ req, actor }) =>
  reply(await createSavedFilter(actor, await parseBody(req, SavedFilterBodySchema)), {
    status: 201,
  }),
);
export const OPTIONS = preflight();
