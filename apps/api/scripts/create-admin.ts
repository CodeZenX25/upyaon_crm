// Dev only: ADMIN_ALLOW_SHORT_PASSWORD=1 accepts a 6-11 character password (refused in production).
// Usage (PowerShell):  $env:ADMIN_EMAIL='you@company.com'; $env:ADMIN_PASSWORD='a long passphrase'; pnpm --filter @re-crm/api admin:create
import { createAdminUser } from '../src/lib/auth/bootstrap';
import { disconnectDb } from '../src/lib/db';

const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error(
    'Set ADMIN_EMAIL and ADMIN_PASSWORD (and optionally ADMIN_NAME) in the environment.',
  );
  process.exit(1);
}
try {
  const { id } = await createAdminUser(
    {
      name: ADMIN_NAME ?? 'Administrator',
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    },
    { allowShortPassword: process.env.ADMIN_ALLOW_SHORT_PASSWORD === '1' },
  );
  console.log(`Admin created (id ${id}). You can now sign in at POST /api/auth/login.`);
} catch (err) {
  // Print the reason only (zod issue paths / conflict text): never the input values.
  console.error(`Failed: ${err instanceof Error ? err.name : 'unknown error'}`);
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
