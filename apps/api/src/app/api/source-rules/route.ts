import { SourceRuleBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createSourceRule, listSourceRules } from '../../../services/source-rule.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listSourceRules(actor, new URL(req.url).searchParams),
);
export const POST = authRoute(async ({ req, actor, meta }) =>
  reply(await createSourceRule(actor, await parseBody(req, SourceRuleBodySchema), meta), {
    status: 201,
  }),
);
export const OPTIONS = preflight();
