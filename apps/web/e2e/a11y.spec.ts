import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, API_PORT } from './support/accounts';
import { loginAs } from './support/auth';

async function expectNoViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

test('login page has no axe violations (light and dark)', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectNoViolations(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectNoViolations(page);
});

test('login page in Bangla has no axe violations', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await expect(page.getByRole('heading', { name: 'সাইন ইন' })).toBeVisible();
  // Let the language transition finish (the switcher is disabled and faded while it runs).
  await expect(page.getByRole('button', { name: /ভাষা ইংরেজিতে/ })).toBeEnabled();
  await expectNoViolations(page);
});

test('forgot password page has no axe violations', async ({ page }) => {
  await page.goto('/forgot-password');
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await expectNoViolations(page);
});

test('admin users page has no axe violations', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.goto('/admin/users');
  await expect(page.getByRole('cell', { name: ADMIN.email })).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(page);
});

test('the create-user dialog has no axe violations', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.goto('/admin/users');
  await page.getByRole('button', { name: 'New user' }).click();
  await expect(page.getByRole('dialog', { name: 'Create user' })).toBeVisible();
  await expectNoViolations(page);
});

test('lead forms page and its dialog have no axe violations', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.goto('/lead-forms');
  await expect(page.getByRole('heading', { name: 'Lead forms' })).toBeVisible();
  // The table fades while loading; check it once it has settled.
  await expect(
    page.getByText('No lead forms yet').or(page.locator('table[aria-busy="false"]')),
  ).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(page);
  await page.getByRole('button', { name: 'New form' }).first().click();
  await expect(page.getByRole('dialog', { name: 'New lead form' })).toBeVisible();
  await expectNoViolations(page);
});

test('lead list and lead detail have no axe violations', async ({ page, request }) => {
  const login = await request.post(`http://localhost:${API_PORT}/api/auth/login`, {
    data: { email: ADMIN.email, password: ADMIN.password },
  });
  const { accessToken } = ((await login.json()) as { data: { accessToken: string } }).data;
  const created = await request.post(`http://localhost:${API_PORT}/api/leads`, {
    headers: { authorization: `Bearer ${accessToken}` },
    data: {
      name: 'A11y Lead',
      phones: [`0191${String(1_000_000 + Math.floor(Math.random() * 8_999_999))}`],
      source: 'manual',
    },
  });
  expect(created.status()).toBe(201);
  await loginAs(page, ADMIN);
  await page.goto('/leads');
  await expect(page.locator('table[aria-busy="false"]')).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(page);
  await page.getByRole('link', { name: 'A11y Lead' }).first().click();
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(page);
});

test('lead import wizard has no axe violations', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.goto('/leads/import');
  await expect(page.getByRole('heading', { name: 'Import leads from CSV' })).toBeVisible();
  await expectNoViolations(page);
  await page.getByLabel('CSV file').setInputFiles({
    name: 'leads.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Phone\nRahim,01712845679\n'),
  });
  await expect(page.getByRole('heading', { name: 'Match the columns' })).toBeVisible();
  await expectNoViolations(page);
});
