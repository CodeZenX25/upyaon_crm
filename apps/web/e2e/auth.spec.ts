import { expect, test } from '@playwright/test';
import { ADMIN } from './support/accounts';
import { alertOf, loginAs } from './support/auth';

test.describe('login', () => {
  test('signs in with valid credentials and shows the dashboard', async ({ page }) => {
    await loginAs(page, ADMIN);
    await expect(page).toHaveURL('/');
    await expect(page.getByText(`Welcome, ${ADMIN.name}`)).toBeVisible();
  });

  test('wrong credentials show a clear error and keep the user on the login page', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('nobody-e2e@example.com');
    await page.getByLabel('Password', { exact: true }).fill('not-the-password-1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOf(page)).toHaveText('The email or password is incorrect.');
    await expect(page).toHaveURL(/\/login/);
  });

  test('client-side validation blocks an empty form with field errors', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('This field is required')).toHaveCount(2);
  });

  test('the session survives a reload (silent refresh from the httpOnly cookie)', async ({
    page,
  }) => {
    await loginAs(page, ADMIN);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 30_000 });
  });

  test('the refresh token is not readable by page scripts', async ({ page }) => {
    await loginAs(page, ADMIN);
    expect(await page.evaluate(() => document.cookie)).not.toContain('refresh_token');
    const stored = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    expect(stored).not.toMatch(/eyJ/); // no JWT in web storage
  });
});

test.describe('logout', () => {
  test('signs out, lands on /login and the app is locked again', async ({ page }) => {
    await loginAs(page, ADMIN);
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('route guard', () => {
  test('redirects anonymous visitors to /login and returns them after signing in', async ({
    page,
  }) => {
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fusers/);
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/admin/users', { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
  });

  test('ignores an external ?next= destination (no open redirect)', async ({ page }) => {
    await page.goto('/login?next=https://evil.example.com');
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/', { timeout: 30_000 });
  });
});

test.describe('password reset screens', () => {
  test('forgot password gives the same answer for any email', async ({ page }) => {
    await page.goto('/forgot-password');
    await page.getByLabel('Email').fill('unknown-e2e@example.com');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  });

  test('reset page without a token explains the problem', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(alertOf(page)).toContainText('missing its token');
  });

  test('reset page with an invalid token shows the server error, translated', async ({ page }) => {
    await page.goto('/reset-password#token=' + 'x'.repeat(43));
    await page.getByLabel('New password', { exact: true }).fill('a-brand-new-passphrase-1');
    await page.getByLabel('Confirm new password').fill('a-brand-new-passphrase-1');
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(alertOf(page)).toContainText('invalid or has expired');
    expect(page.url()).not.toContain('token=');
  });

  test('mismatching confirmation is caught before submitting', async ({ page }) => {
    await page.goto('/reset-password#token=' + 'x'.repeat(43));
    await page.getByLabel('New password', { exact: true }).fill('a-brand-new-passphrase-1');
    await page.getByLabel('Confirm new password').fill('something-else-entirely-1');
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(page.getByText('Passwords do not match')).toBeVisible();
  });
});
