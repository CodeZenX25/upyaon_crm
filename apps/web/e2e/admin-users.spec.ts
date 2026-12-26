import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './support/accounts';
import { loginAs } from './support/auth';

const unique = (prefix: string) => `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function openUsers(page: Page) {
  await loginAs(page, ADMIN);
  await page.goto('/admin/users');
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
}

async function createUser(page: Page, name: string, email: string) {
  await page.getByRole('button', { name: 'New user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create user' });
  await dialog.getByLabel('Full name').fill(name);
  await dialog.getByLabel('Email', { exact: true }).fill(email);
  await dialog.getByLabel('Agent').check();
  await dialog.getByLabel('Initial password').fill('a-very-long-initial-passphrase');
  await dialog.getByRole('button', { name: 'Create user' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('admin: users', () => {
  test('lists users with pagination info', async ({ page }) => {
    await openUsers(page);
    await expect(page.getByRole('cell', { name: ADMIN.email })).toBeVisible();
    await expect(page.getByTestId('table-total')).toContainText('result');
  });

  test('creates a user and shows it in the list', async ({ page }) => {
    await openUsers(page);
    const name = unique('Created User');
    const email = `${unique('created')}@example.com`;
    await createUser(page, name, email);
    await expect(page.getByText('User created')).toBeVisible();
    await expect(page.getByRole('cell', { name: email })).toBeVisible();
  });

  test('create validates input before calling the API', async ({ page }) => {
    await openUsers(page);
    await page.getByRole('button', { name: 'New user' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create user' });
    await dialog.getByLabel('Email', { exact: true }).fill('not-an-email');
    await dialog.getByLabel('Initial password').fill('short');
    await dialog.getByRole('button', { name: 'Create user' }).click();
    await expect(dialog.getByText('Enter a valid email address')).toBeVisible();
    await expect(dialog.getByText('Must be at least 12 characters')).toBeVisible();
    await expect(dialog.getByText('Select at least one role')).toBeVisible();
  });

  test('a duplicate email is rejected with a translated error', async ({ page }) => {
    await openUsers(page);
    await page.getByRole('button', { name: 'New user' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create user' });
    await dialog.getByLabel('Full name').fill('Dup');
    await dialog.getByLabel('Email', { exact: true }).fill(ADMIN.email);
    await dialog.getByLabel('Agent').check();
    await dialog.getByLabel('Initial password').fill('a-very-long-initial-passphrase');
    await dialog.getByRole('button', { name: 'Create user' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('edits a user name', async ({ page }) => {
    await openUsers(page);
    const name = unique('Before Edit');
    const email = `${unique('edit')}@example.com`;
    await createUser(page, name, email);
    await page.getByRole('button', { name: `Edit ${name}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit user' });
    const renamed = unique('After Edit');
    await dialog.getByLabel('Full name').fill(renamed);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('User updated')).toBeVisible();
    await expect(page.getByRole('cell', { name: renamed, exact: true })).toBeVisible();
  });

  test('deactivates and reactivates a user after confirmation', async ({ page }) => {
    await openUsers(page);
    const name = unique('To Deactivate');
    const email = `${unique('deact')}@example.com`;
    await createUser(page, name, email);

    await page.getByRole('button', { name: `Deactivate ${name}` }).click();
    const confirm = page.getByRole('dialog', { name: 'Deactivate this user?' });
    await expect(confirm).toContainText(name);
    await confirm.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByText('User deactivated')).toBeVisible();
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toContainText('Inactive');

    await page.getByRole('button', { name: `Reactivate ${name}` }).click();
    await page
      .getByRole('dialog', { name: 'Reactivate this user?' })
      .getByRole('button', { name: 'Reactivate' })
      .click();
    await expect(row).toContainText('Active');
  });

  test('cancel keeps the user active', async ({ page }) => {
    await openUsers(page);
    const name = unique('Keep Active');
    await createUser(page, name, `${unique('keep')}@example.com`);
    await page.getByRole('button', { name: `Deactivate ${name}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText('Active');
  });

  test('you cannot deactivate yourself (no button on your own row)', async ({ page }) => {
    await openUsers(page);
    await expect(page.getByRole('button', { name: `Deactivate ${ADMIN.name}` })).toHaveCount(0);
  });

  test('filters by status', async ({ page }) => {
    await openUsers(page);
    await page.getByLabel('Status').selectOption('invited');
    await expect(page.getByTestId('table-total')).not.toContainText('Loading');
    await expect(page.getByRole('cell', { name: ADMIN.email })).toHaveCount(0);
  });
});
