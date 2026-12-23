import { ForgotPasswordBodySchema } from '@re-crm/shared';
import { authRateLimit } from '../../../../lib/auth/auth-rate-limit';
import { preflight } from '../../../../lib/handler';
import { publicRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { forgotPassword } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const POST = publicRoute(
  async ({ req, meta }) => {
    const { email } = await parseBody(req, ForgotPasswordBodySchema);
    await forgotPassword(email, meta);
    // Same answer whether or not the account exists.
    return { message: 'If an account exists for this email, a reset link has been sent.' };
  },
  { rateLimit: authRateLimit },
);
export const OPTIONS = preflight();
