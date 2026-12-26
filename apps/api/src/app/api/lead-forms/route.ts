import { LeadFormBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createLeadForm, listLeadForms } from '../../../services/lead-form.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listLeadForms(actor, new URL(req.url).searchParams),
);
export const POST = authRoute(async ({ req, actor, meta }) =>
  reply(await createLeadForm(actor, await parseBody(req, LeadFormBodySchema), meta), {
    status: 201,
  }),
);
export const OPTIONS = preflight();
