import { z } from 'zod';
import { CreateUserBodySchema, PASSWORD_MAX_LENGTH } from '@re-crm/shared';
import { recordAudit } from '../../services/audit.service';
import { UserModel } from '../../models/user.model';
import { ConflictError } from '../errors';
import { connectDb } from '../db';
import { hashPassword } from './password';

/**
 * Create the first ADMIN (there is no public sign-up). Refuses if the email is taken.
 * Used by `pnpm --filter @re-crm/api admin:create`; the password comes from the environment,
 * never from argv (shell history) and is never printed.
 */
export async function createAdminUser(
  input: { name: string; email: string; password: string },
  options: { allowShortPassword?: boolean } = {},
): Promise<{ id: string }> {
  // Local-development escape hatch (CLI only, never in production): accept a password of 6 to 11
  // characters instead of the 12 the policy requires. Login has no minimum, so it still works.
  if (options.allowShortPassword && process.env.NODE_ENV === 'production')
    throw new Error('allowShortPassword is not available in production');
  const parsed = options.allowShortPassword
    ? {
        ...CreateUserBodySchema.omit({ password: true }).parse({ ...input, roles: ['ADMIN'] }),
        password: z.string().min(6).max(PASSWORD_MAX_LENGTH).parse(input.password),
      }
    : CreateUserBodySchema.parse({ ...input, roles: ['ADMIN'] });
  await connectDb();
  if (await UserModel.exists({ email: parsed.email }))
    throw new ConflictError('A user with this email already exists');
  const user = await UserModel.create({
    name: parsed.name,
    email: parsed.email,
    roles: ['ADMIN'],
    status: 'active',
    passwordHash: await hashPassword(parsed.password),
    passwordChangedAt: new Date(),
  });
  await recordAudit(
    {
      action: 'user.created',
      targetType: 'user',
      targetId: String(user._id),
      metadata: { roles: ['ADMIN'], via: 'bootstrap' },
    },
    { ip: 'cli' },
  );
  return { id: String(user._id) };
}
