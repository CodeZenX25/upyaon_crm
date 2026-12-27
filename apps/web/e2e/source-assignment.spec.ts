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

test('an ad without a rule is reported; its rule sends the next lead to the agent', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const pageId = `7${digits(12)}`;
  const formId = `6${digits(12)}`;
  const ad = { id: `3${digits(12)}`, name: `Ad ${digits(8)}` };
  await loginAs(page, ADMIN);
  await connectPage(page, pageId);

  const first = await metaLead(request, pageId, formId, ad);
  await notify(request, pageId, formId, first.id);
  await openLead(page, first.name);

  await page.goto('/assignment');
  const createRule = page.getByRole('button', { name: `Create rule for ${ad.name}` });
  await expect(createRule).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(page);
  await createRule.click();
  const dialog = page.getByRole('dialog', { name: 'New rule' });
  await expect(dialog.getByLabel('Source', { exact: true })).toHaveValue(ad.id);
  await dialog.getByLabel(/^Agent/).selectOption({ label: AGENT.name });
  await expectNoViolations(page);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(ad.name) })).toHaveCount(1);
  await expect(page.getByRole('row', { name: new RegExp(ad.name) })).toContainText(AGENT.name);
  await expect(createRule).toHaveCount(0);

  // Counting changes nothing.
  await page.getByRole('button', { name: `Assign waiting leads of ${ad.name}` }).click();
  const existing = page.getByRole('dialog', { name: 'Assign waiting leads' });
  await existing.getByRole('button', { name: 'Count the leads' }).click();
  await expect(existing.getByText(/No leads are waiting|will go to/)).toBeVisible();
  await expectNoViolations(page);
  await existing.getByRole('button', { name: 'Cancel' }).click();

  const second = await metaLead(request, pageId, formId, ad);
  await notify(request, pageId, formId, second.id);
  await openLead(page, second.name);

  // An agent only sees their own leads, so opening it shows who got it.
  const context = await browser.newContext();
  const agentPage = await context.newPage();
  await loginAs(agentPage, AGENT);
  await agentPage.getByRole('link', { name: /Notifications, \d+ unread/ }).click();
  const link = agentPage.getByRole('link', { name: second.name, exact: true });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await expectNoViolations(agentPage);
  await link.click();
  await expect(agentPage.getByRole('heading', { name: second.name, exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await context.close();

  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Results per agent and ad source' }),
  ).toBeVisible();
  await expectNoViolations(page);
});

test('an agent cannot see rules or reports', async ({ page }) => {
  await loginAs(page, AGENT);
  await expect(page.getByRole('heading', { name: 'Results per agent and ad source' })).toHaveCount(
    0,
  );
  await expect(page.getByRole('link', { name: 'Assignment' })).toHaveCount(0);
  await page.goto('/assignment');
  await expect(page.getByRole('heading', { name: 'Lead assignment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New rule' })).toHaveCount(0);
});
