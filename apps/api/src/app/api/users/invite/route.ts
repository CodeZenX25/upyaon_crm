import { InviteUserBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { inviteUser } from '../../../../services/user.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ req, actor, meta }) => {
  const body = await parseBody(req, InviteUserBodySchema);
  return reply(await inviteUser(actor, body, meta), { status: 201 });
});
export const OPTIONS = preflight();
