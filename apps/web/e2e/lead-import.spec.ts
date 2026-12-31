import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './support/accounts';
import { loginAs } from './support/auth';

const fixture = (name: string) => resolve('../../packages/shared/fixtures', name);

// The two sample files carry fixed phone numbers and ids, so they are imported once per run.
test.describe.configure({ mode: 'serial', retries: 0 });
test.skip(({ isMobile }) => isMobile, 'the fixtures can only be imported once into the shared DB');

async function upload(page: Page, name: string) {
  await page.goto('/leads/import');
  await page.getByLabel('CSV file').setInputFiles(fixture(name));
  await expect(page.getByRole('heading', { name: 'Match the columns' })).toBeVisible();
}

async function checkAndImport(page: Page, expected: string[], button: string) {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByLabel('I confirm these people agreed to be contacted').check();
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByRole('heading', { name: 'What will happen' })).toBeVisible({
    timeout: 60_000,
  });
  const summary = page.getByTestId('import-summary');
  for (const text of expected) await expect(summary).toContainText(text);
  await page.getByRole('button', { name: button }).click();
  await expect(page.getByText(/Import finished:/)).toBeVisible({ timeout: 60_000 });
}

async function openLead(page: Page, name: string) {
  await page.getByRole('link', { name: 'View leads' }).click();
  await page.getByLabel('Search leads').fill(name);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible({ timeout: 30_000 });
}

test('the Meta export imports without editing and keeps its attribution', async ({ page }) => {
  await loginAs(page, ADMIN);
  await upload(page, 'meta-leads-export.csv');
  await expect(page.getByLabel('Header is on row')).toHaveValue('1');
  await expect(page.getByText(/Recognised as a Meta Lead Ads export/)).toBeVisible();
  await checkAndImport(page, ['Rows54', 'New leads50', 'Invalid phone1'], 'Import 52 leads');

  await openLead(page, 'Fixture Person 1');
  const details = page.getByRole('region', { name: 'Lead details' });
  await expect(details).toContainText('+8801731000137');
  await expect(details).toContainText('Meta Lead Ads (import)');
  await expect(details).toContainText('Sagufta Booking - Image');
  await expect(details.locator('time').first()).toHaveAttribute(
    'datetime',
    '2026-12-13T09:15:00.000Z',
  );
  const touch = page.getByRole('region', { name: 'First attribution' });
  for (const text of [
    'Sagufta Booking - Image',
    '2200000000000001',
    'Booking ad 1',
    'Booking form Dec 2026',
  ])
    await expect(touch).toContainText(text);
  await expect(page.getByRole('region', { name: 'Extra information' })).toContainText(
    '৩ মাসের মধ্যে',
  );

  // The same file again adds nothing.
  await upload(page, 'meta-leads-export.csv');
  await page.getByRole('button', { name: 'Use saved settings and check' }).click();
  await expect(page.getByRole('heading', { name: 'What will happen' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId('import-summary')).toContainText('New leads0');
  await expect(page.getByRole('button', { name: 'Import 0 leads' })).toBeDisabled();
});

test('the Bangla list with a title row imports without editing', async ({ page }) => {
  await loginAs(page, ADMIN);
  await upload(page, 'manual-list-bn.csv');
  await expect(page.getByLabel('Header is on row')).toHaveValue('2');
  await checkAndImport(page, ['Rows7', 'New leads6', 'Invalid phone1'], 'Import 6 leads');

  await openLead(page, 'রহিম উদ্দিন');
  const details = page.getByRole('region', { name: 'Lead details' });
  await expect(details).toContainText('+8801812100001');
  await expect(details).toContainText('manual_import');
  await expect(page.getByText('শুক্রবার সাইট দেখতে আসবেন।')).toBeVisible();
  await expect(page.getByRole('region', { name: 'First attribution' })).toBeVisible();
});
