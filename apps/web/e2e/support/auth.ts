import { expect, type Page } from '@playwright/test';

/** Page alerts only: Next.js also renders an empty role=alert route announcer. */
export const alertOf = (page: Page) =>
  page.locator('[role="alert"]:not(#__next-route-announcer__)');

export async function loginAs(page: Page, account: { email: string; password: string }) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 30_000 });
}
