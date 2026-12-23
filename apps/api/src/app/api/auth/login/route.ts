import { LoginBodySchema } from '@re-crm/shared';
import { refreshCookie } from '../../../../lib/auth/cookies';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { preflight, reply } from '../../../../lib/handler';
import { publicRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { login } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = publicRoute(
  async ({ req, meta }) => {
    const body = await parseBody(req, LoginBodySchema);
    const { session, refreshToken, refreshMaxAgeSeconds } = await login(body, meta);
    return reply(session, {
      headers: { 'Set-Cookie': refreshCookie(refreshToken, refreshMaxAgeSeconds) },
    });
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
