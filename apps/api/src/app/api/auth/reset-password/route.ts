import { ResetPasswordBodySchema } from '@re-crm/shared';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { preflight } from '../../../../lib/handler';
import { publicRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { resetPassword } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = publicRoute(
  async ({ req, meta }) => {
    const body = await parseBody(req, ResetPasswordBodySchema);
    await resetPassword(body, meta);
    return { message: 'Password updated. Please sign in.' };
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
