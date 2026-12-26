import { AddActivityBodySchema, IdParamsSchema } from '@re-crm/shared';
import { preflight, reply } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody, parseParams } from '../../../../../lib/validation';
import { addActivity, listActivities } from '../../../../../services/lead-activity.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ req, actor, params }) =>
  listActivities(actor, parseParams(params, IdParamsSchema).id, new URL(req.url).searchParams),
);
export const POST = authRoute<P>(async ({ req, actor, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return reply(await addActivity(actor, id, await parseBody(req, AddActivityBodySchema)), {
    status: 201,
  });
});
export const OPTIONS = preflight();
