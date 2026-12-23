import { ChangePasswordBodySchema } from '@re-crm/shared';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { refreshCookie } from '../../../../lib/auth/cookies';
import { preflight, reply } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { changePassword } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(
  async ({ req, actor, meta }) => {
    const body = await parseBody(req, ChangePasswordBodySchema);
    const { session, refreshToken, refreshMaxAgeSeconds } = await changePassword(actor, body, meta);
    return reply(session, {
      headers: { 'Set-Cookie': refreshCookie(refreshToken, refreshMaxAgeSeconds) },
    });
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
