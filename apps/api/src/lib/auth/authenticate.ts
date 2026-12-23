import { ERROR_CODES } from '@re-crm/shared';
import { UnauthorizedError } from '../errors';
import { UserModel } from '../../models/user.model';
import type { Actor } from './rbac';
import { verifyAccessToken } from './tokens';

function bearerToken(req: Request): string {
  const header = req.headers.get('authorization');
  const match = header ? /^Bearer ([A-Za-z0-9._-]+)$/.exec(header) : null;
  if (!match?.[1])
    throw new UnauthorizedError('Authentication required', { code: ERROR_CODES.UNAUTHORIZED });
  return match[1];
}

/**
 * Verify the bearer access token, then load the user FRESH from the database. Roles, team and
 * status therefore always reflect the present state: a deactivated user or one who changed
 * their password is rejected immediately, not after the 15-minute token expiry.
 */
export async function authenticate(req: Request): Promise<Actor> {
  const claims = await verifyAccessToken(bearerToken(req));
  const user = await UserModel.findById(claims.userId).select(
    'roles status teamId passwordChangedAt',
  );
  const denied = () =>
    new UnauthorizedError('Authentication required', { code: ERROR_CODES.UNAUTHORIZED });
  if (!user || user.status !== 'active') throw denied();
  if (
    user.passwordChangedAt &&
    claims.issuedAt < Math.floor(user.passwordChangedAt.getTime() / 1000)
  )
    throw denied();
  return {
    id: String(user._id),
    roles: [...user.roles],
    teamId: user.teamId ? String(user.teamId) : null,
  };
}
