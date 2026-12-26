import { execSync } from 'node:child_process';
import { ADMIN, AGENT, API_PORT, DB_PORT, JWT_SECRET } from './support/accounts';

const api = `http://localhost:${API_PORT}`;

/** Creates the first admin (CLI, like a real deployment) and one AGENT through the admin API. */
export default async function globalSetup() {
  try {
    execSync('pnpm --filter @re-crm/api admin:create', {
      stdio: 'pipe',
      env: {
        ...process.env,
        ADMIN_NAME: ADMIN.name,
        ADMIN_EMAIL: ADMIN.email,
        ADMIN_PASSWORD: ADMIN.password,
        MONGODB_URI: `mongodb://127.0.0.1:${DB_PORT}/recrm?directConnection=true`,
        JWT_ACCESS_SECRET: JWT_SECRET,
        LOG_LEVEL: 'silent',
      },
    });
  } catch {
    // Already exists (reused database from a previous local run): fine, verified by the login below.
  }

  const login = await fetch(`${api}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password }),
  });
  if (!login.ok) throw new Error(`e2e setup: admin login failed (${login.status})`);
  const { data } = (await login.json()) as { data: { accessToken: string } };

  const created = await fetch(`${api}/api/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${data.accessToken}` },
    body: JSON.stringify({
      name: AGENT.name,
      email: AGENT.email,
      roles: AGENT.roles,
      password: AGENT.password,
    }),
  });
  if (!created.ok && created.status !== 409) {
    throw new Error(`e2e setup: could not create the agent (${created.status})`);
  }
}
