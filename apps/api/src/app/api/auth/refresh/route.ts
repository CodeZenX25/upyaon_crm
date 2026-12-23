import {
  assertTrustedOrigin,
  readRefreshCookie,
  refreshCookie,
  clearRefreshCookie,
} from '../../../../lib/auth/cookies';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { preflight, reply } from '../../../../lib/handler';
import { publicRoute } from '../../../../lib/route';
import { UnauthorizedError } from '../../../../lib/errors';
import { refresh } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = publicRoute(
  async ({ req, meta }) => {
    assertTrustedOrigin(req);
    try {
      const { session, refreshToken, refreshMaxAgeSeconds } = await refresh(
        readRefreshCookie(req),
        meta,
      );
      return reply(session, {
        headers: { 'Set-Cookie': refreshCookie(refreshToken, refreshMaxAgeSeconds) },
      });
    } catch (err) {
      // A dead session: also tell the browser to drop the cookie.
      if (err instanceof UnauthorizedError) err.headers['Set-Cookie'] = clearRefreshCookie();
      throw err;
    }
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
