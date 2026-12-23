import { clearRefreshCookie } from '../../../../lib/auth/cookies';
import { preflight, reply } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { logoutAll } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ actor, meta }) => {
  await logoutAll(actor, meta);
  return reply({ loggedOut: true }, { headers: { 'Set-Cookie': clearRefreshCookie() } });
});
export const OPTIONS = preflight();
