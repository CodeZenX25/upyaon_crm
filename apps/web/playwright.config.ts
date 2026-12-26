import { defineConfig, devices } from '@playwright/test';
import { API_PORT, DB_PORT, JWT_SECRET } from './e2e/support/accounts';

const WEB_PORT = 3100;
const reuse = !process.env.CI;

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
        MONGODB_URI: `mongodb://127.0.0.1:${DB_PORT}/recrm?directConnection=true`,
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
      command: `pnpm --filter @re-crm/web exec next dev -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      reuseExistingServer: reuse,
      timeout: 180_000,
      env: { API_URL: `http://localhost:${API_PORT}`, NEXT_DIST_DIR: '.next-e2e' },
    },
  ],
});
