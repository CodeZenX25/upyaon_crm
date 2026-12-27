import { defineConfig, devices } from '@playwright/test';
import { API_PORT, DB_PORT, GRAPH_PORT, JWT_SECRET, META_APP_SECRET } from './e2e/support/accounts';

const WEB_PORT = 3100;
const reuse = !process.env.CI;

const MONGODB_URI = `mongodb://127.0.0.1:${DB_PORT}/recrm?directConnection=true`;
// Throwaway values; the "Meta" they talk to is e2e/support/fake-graph.mjs.
const META_ENV = {
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  META_APP_SECRET,
  META_WEBHOOK_VERIFY_TOKEN: 'e2e-only-verify-token',
  META_GRAPH_API_VERSION: 'v99.0',
  META_GRAPH_BASE_URL: `http://127.0.0.1:${GRAPH_PORT}`,
};

// Self-contained: starts an in-memory MongoDB replica set, the API and the web app.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: 'on-first-retry' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: `node ../../scripts/mem-mongo.mjs ${DB_PORT}`,
      port: DB_PORT,
      reuseExistingServer: reuse,
      timeout: 180_000,
    },
    {
      command: `pnpm --filter @re-crm/api exec next dev -p ${API_PORT}`,
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: reuse,
      timeout: 180_000,
      env: {
        ...META_ENV,
        MONGODB_URI,
        LOG_LEVEL: 'silent',
        NEXT_DIST_DIR: '.next-e2e',
        // Throwaway value for the e2e run only (the DB is in-memory). Not a real secret.
        JWT_ACCESS_SECRET: JWT_SECRET,
        // The browser's Origin (the web app) must be trusted for cookie endpoints (refresh, logout).
        APP_URL: `http://localhost:${WEB_PORT}`,
        // Many tests sign in from one IP within a minute.
        AUTH_RATE_LIMIT_LIMIT: '1000',
        // Every browser shares one rate-limit bucket here, and the inventory grid makes many calls.
        RATE_LIMIT_LIMIT: '10000',
        // The generated website-form snippets must post to THIS api, and every test shares one IP.
        PUBLIC_API_URL: `http://localhost:${API_PORT}`,
        PUBLIC_FORM_RATE_LIMIT_LIMIT: '10000',
        PUBLIC_FORM_GLOBAL_LIMIT: '100000',
      },
    },
    {
      command: `node e2e/support/fake-graph.mjs ${GRAPH_PORT}`,
      url: `http://127.0.0.1:${GRAPH_PORT}/_health`,
      reuseExistingServer: reuse,
    },
    {
      // The real worker: it imports the leads the webhook announces.
      command: 'pnpm --filter @re-crm/worker exec tsx src/index.ts',
      wait: { stdout: /outbox consumer started/ },
      timeout: 60_000,
      env: {
        ...META_ENV,
        MONGODB_URI,
        LOG_LEVEL: 'info',
        OUTBOX_POLL_INTERVAL_MS: '200',
        META_MAINTENANCE_INTERVAL_MS: '500',
      },
    },
    {
      command: `pnpm --filter @re-crm/web exec next dev -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      reuseExistingServer: reuse,
      timeout: 180_000,
      env: { API_URL: `http://localhost:${API_PORT}`, NEXT_DIST_DIR: '.next-e2e' },
    },
  ],
});
