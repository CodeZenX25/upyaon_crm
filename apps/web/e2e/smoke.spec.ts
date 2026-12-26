import { expect, test } from '@playwright/test';
import { ADMIN } from './support/accounts';
import { loginAs } from './support/auth';

test('dashboard shows a healthy API status after signing in', async ({ page }) => {
  await loginAs(page, ADMIN);
  const status = page.getByTestId('api-status');
  await expect(status).toHaveText('Healthy', { timeout: 30_000 });
  await expect(status).toHaveAttribute('data-state', 'healthy');
});

test('login page renders and the language toggle switches to Bangla', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await expect(page.getByRole('heading', { name: 'সাইন ইন' })).toBeVisible();
});
