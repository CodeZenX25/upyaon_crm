import {
  assertTrustedOrigin,
  clearRefreshCookie,
  readRefreshCookie,
} from '../../../../lib/auth/cookies';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { preflight, reply } from '../../../../lib/handler';
import { publicRoute } from '../../../../lib/route';
import { logout } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = publicRoute(
  async ({ req, meta }) => {
    assertTrustedOrigin(req);
    await logout(readRefreshCookie(req), meta);
    return reply({ loggedOut: true }, { headers: { 'Set-Cookie': clearRefreshCookie() } });
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
