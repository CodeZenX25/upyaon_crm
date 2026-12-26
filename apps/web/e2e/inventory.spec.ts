import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, AGENT } from './support/accounts';
import { loginAs } from './support/auth';

const unique = (prefix: string) => `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

const HEADER = 'unitNo,block,unitType,floor,sizeSqft,bedrooms,facing,price';
const csvOf = (prefix: string) =>
  [
    HEADER,
    `${prefix}-1,,APARTMENT,1,1200,3,N,9500000`,
    `${prefix}-2,,APARTMENT,2,1250,3,E,9800000`,
    `${prefix}-3,,APARTMENT,3,1300,3,S,10100000`,
    `${prefix}-3,,APARTMENT,3,1300,3,S,10100000`, // duplicate in file
    `${prefix}-4,,APARTMENT,4,abc,3,S,10100000`, // bad number
  ].join('\n');

async function createProject(page: Page, name: string) {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  await page.getByRole('button', { name: 'New project' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByLabel('Project name').fill(name);
  await dialog.getByLabel('City').fill('Dhaka');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 30_000 });
}

async function importCsv(page: Page, csv: string) {
  await page.getByRole('button', { name: 'Import CSV' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import units from CSV' });
  await dialog.getByLabel('CSV file').setInputFiles({
    name: 'units.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  return dialog;
}

test.describe('inventory', () => {
  test('imports a CSV with an error preview, then filters the grid by status', async ({ page }) => {
    await loginAs(page, ADMIN);
    const prefix = unique('U').slice(0, 12);
    await createProject(page, unique('E2E Tower'));

    const dialog = await importCsv(page, csvOf(prefix));
    // Nothing is written yet: the preview comes from the server's dry run.
    await expect(dialog.getByText('Duplicate unit number in this file.')).toBeVisible();
    await expect(dialog.getByText('Not a valid number.')).toBeVisible();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download error report' }).click();
    expect((await download).suggestedFilename()).toBe('unit-import-errors.csv');

    await dialog.getByRole('button', { name: /Import 3 valid units/ }).click();
    await expect(dialog.getByText('3 units imported.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Finish' }).click();
    await expect(dialog).toBeHidden();

    const grid = page.getByRole('list', { name: 'Units' });
    await expect(grid.getByRole('button')).toHaveCount(3);

    // Hold one unit, then filter on each status.
    await grid.getByRole('button', { name: new RegExp(`${prefix}-1`) }).click();
    const drawer = page.getByRole('dialog', { name: new RegExp(`Unit ${prefix}-1`, 'i') });
    await drawer.getByRole('button', { name: 'Hold unit' }).click();
    await expect(page.getByText('Unit held.')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');

    const filter = page.getByRole('group', { name: 'Filter units by status' });
    await filter.getByRole('button', { name: /^Held/ }).click();
    await expect(grid.getByRole('button')).toHaveCount(1);
    await filter.getByRole('button', { name: /^Available/ }).click();
    await expect(grid.getByRole('button')).toHaveCount(2);
    await filter.getByRole('button', { name: /^Sold/ }).click();
    await expect(page.getByText('No matching units')).toBeVisible();
    await filter.getByRole('button', { name: /^All/ }).click();
    await expect(grid.getByRole('button')).toHaveCount(3);
  });

  test('rejects a file with missing columns and shows a plain explanation', async ({ page }) => {
    await loginAs(page, ADMIN);
    await createProject(page, unique('E2E Bad CSV'));
    const dialog = await importCsv(page, 'unitNo,floor\nA-1,1');
    await expect(dialog.getByText(/Required columns are missing/)).toBeVisible();
  });

  test('read-only roles cannot manage inventory', async ({ page, browser, baseURL }) => {
    await loginAs(page, ADMIN);
    const name = unique('E2E Readonly');
    await createProject(page, name);

    const context = await browser.newContext({ baseURL });
    try {
      const agent = await context.newPage();
      await loginAs(agent, AGENT);
      await agent.goto('/projects');
      await expect(agent.getByRole('link', { name })).toBeVisible({ timeout: 30_000 });
      await expect(agent.getByRole('button', { name: 'New project' })).toHaveCount(0);
      await agent.getByRole('link', { name }).click();
      await expect(agent.getByRole('heading', { name })).toBeVisible({ timeout: 30_000 });
      await expect(agent.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);
      await expect(agent.getByRole('button', { name: 'Add unit' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('project detail has no axe violations', async ({ page }) => {
    await loginAs(page, ADMIN);
    await createProject(page, unique('E2E A11y'));
    const dialog = await importCsv(page, csvOf(unique('A').slice(0, 10)));
    await expect(dialog.getByText('Not a valid number.')).toBeVisible();
    await dialog.getByRole('button', { name: /Import 3 valid units/ }).click();
    await dialog.getByRole('button', { name: 'Finish' }).click();
    await expect(page.getByRole('list', { name: 'Units' }).getByRole('button')).toHaveCount(3);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(
      results.violations.map(
        (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
      ),
    ).toEqual([]);
  });
});
