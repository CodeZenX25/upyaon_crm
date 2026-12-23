import { expect, test } from '@playwright/test';

test('home page shows a healthy API status', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'RE-CRM' })).toBeVisible();
  const status = page.getByTestId('api-status');
  await expect(status).toHaveText('Healthy', { timeout: 30_000 });
  await expect(status).toHaveAttribute('data-state', 'healthy');
});

test('language toggle switches to Bangla', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await expect(page.getByTestId('api-status')).toHaveText('সুস্থ', { timeout: 30_000 });
});
