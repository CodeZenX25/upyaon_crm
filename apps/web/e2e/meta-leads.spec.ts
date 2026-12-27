import { expect, test } from '@playwright/test';
import { ADMIN, AGENT } from './support/accounts';
import { loginAs } from './support/auth';
import {
  connectPage,
  digits,
  expectNoViolations,
  metaLead,
  notify,
  openLead,
} from './support/meta';

test('connect a page, receive a lead, recover a dropped one, map the form', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const pageId = `7${digits(12)}`;
  const formId = `6${digits(12)}`;
  await loginAs(page, ADMIN);

  const card = await connectPage(page, pageId);

  // Delivered by the webhook, with its ad.
  const first = await metaLead(request, pageId, formId);
  await notify(request, pageId, formId, first.id);
  await openLead(page, first.name);
  await expect(page.getByText('E2E campaign').first()).toBeVisible();
  await expect(page.getByText('E2E ad set').first()).toBeVisible();
  await expect(page.getByText('Uttara')).toBeVisible();

  // The webhook never hears of this one: the check finds it.
  const dropped = await metaLead(request, pageId, formId);
  await page.goto('/integrations/meta');
  await card.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText('The check starts within a minute.')).toBeVisible();
  await openLead(page, dropped.name);

  await page.goto('/integrations/meta');
  await expect(card).toContainText('Completed');
  await expect(
    page.locator('table[aria-busy="false"]').or(page.getByText('No failed leads')),
  ).toBeVisible();
  await expectNoViolations(page);

  await page.getByRole('link', { name: 'Form questions' }).click();
  await page.getByRole('button', { name: `Edit Form ${formId}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel(/^Phone/)).toHaveValue('phone_number');
  await expect(dialog.getByTestId('kept-questions')).toContainText('which_area?');
  await expectNoViolations(page);
  await dialog.getByLabel('Preferred location').selectOption('which_area?');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(formId) })).toContainText('Confirmed');
});

test('an agent has no access to the integration', async ({ page }) => {
  await loginAs(page, AGENT);
  await expect(page.getByRole('link', { name: 'Meta lead ads' })).toHaveCount(0);
  await page.goto('/integrations/meta');
  await expect(page.getByRole('button', { name: 'Check now' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Meta lead ads' })).toHaveCount(0);
});
