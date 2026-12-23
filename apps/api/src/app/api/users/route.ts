import { CreateUserBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createUser, listUsers } from '../../../services/user.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) => listUsers(actor, new URL(req.url).searchParams));
export const POST = authRoute(async ({ req, actor, meta }) => {
  const body = await parseBody(req, CreateUserBodySchema);
  return reply(await createUser(actor, body, meta), { status: 201 });
});
export const OPTIONS = preflight();
