import { defineConfig, devices } from '@playwright/test';

const WEB_PORT = 3100;
const API_PORT = 3101;
const DB_PORT = 27018;
const reuse = !process.env.CI;

// Self-contained: starts an in-memory MongoDB replica set, the API and the web app.
export default defineConfig({
  testDir: './e2e',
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
        // Throwaway value for the e2e run only (the DB is in-memory). Not a real secret.
        JWT_ACCESS_SECRET: 'e2e-only-throwaway-secret-0123456789-abcdefghij',
      },
    },
    {
      command: `pnpm --filter @re-crm/web exec next dev -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: reuse,
      timeout: 180_000,
      env: { API_URL: `http://localhost:${API_PORT}` },
    },
  ],
});
