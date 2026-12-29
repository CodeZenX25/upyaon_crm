import { expect, test } from '@playwright/test';
import { ADMIN, AGENT } from './support/accounts';
import { loginAs } from './support/auth';

test.describe('role-based navigation', () => {
  test('an ADMIN sees the Users link and can open the page', async ({ page, isMobile }) => {
    await loginAs(page, ADMIN);
    // On phones the later entries are in the "More" sheet.
    if (isMobile) await page.getByRole('button', { name: 'More' }).click();
    const link = page.getByRole('link', { name: 'Users' });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL('/admin/users');
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
  });

  test('an AGENT does not see Users, and a typed URL shows "no access"', async ({ page }) => {
    await loginAs(page, AGENT);
    await expect(page.getByRole('link', { name: 'Dashboard' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);

    await page.goto('/admin/users');
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible({
      timeout: 30_000,
    });
  });

  test('the API itself refuses an AGENT (the UI is not the only gate)', async ({ page }) => {
    await loginAs(page, AGENT);
    const status = await page.evaluate(async () => {
      const r = await fetch('/api/auth/refresh', { method: 'POST' });
      const token = ((await r.json()) as { data: { accessToken: string } }).data.accessToken;
      const users = await fetch('/api/users', { headers: { Authorization: `Bearer ${token}` } });
      return users.status;
    });
    expect(status).toBe(403);
  });
});
