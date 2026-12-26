import { CreateLeadBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createLead, listLeads } from '../../../services/lead.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) => listLeads(actor, new URL(req.url).searchParams));
/** 201 for a new lead, 200 when the phone already belonged to a lead and the data was merged. */
export const POST = authRoute(async ({ req, actor, meta }) => {
  const result = await createLead(actor, await parseBody(req, CreateLeadBodySchema), meta);
  return reply(result, { status: result.duplicate ? 200 : 201 });
});
export const OPTIONS = preflight();
