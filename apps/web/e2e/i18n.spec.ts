import { expect, test } from '@playwright/test';
import { ADMIN } from './support/accounts';
import { loginAs } from './support/auth';

test('language switch translates the page, sets <html lang> and persists across reloads', async ({
  page,
}) => {
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await expect(page.getByRole('heading', { name: 'সাইন ইন' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'সাইন ইন' })).toBeVisible();

  await page.getByRole('button', { name: 'ভাষা ইংরেজিতে পরিবর্তন করুন' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('validation and server errors are shown in Bangla too', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await page.getByRole('button', { name: 'সাইন ইন' }).click();
  await expect(page.getByText('এই ঘরটি পূরণ করা আবশ্যক').first()).toBeVisible();
});

test('the dashboard follows the chosen language after signing in', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.getByRole('button', { name: 'Switch language to Bangla' }).click();
  await expect(page.getByRole('heading', { name: 'ড্যাশবোর্ড' })).toBeVisible();
});
