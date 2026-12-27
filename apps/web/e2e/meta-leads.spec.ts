import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN, AGENT, API_PORT, GRAPH_PORT, META_APP_SECRET } from './support/accounts';
import { loginAs } from './support/auth';

const hook = `http://localhost:${API_PORT}/api/webhooks/meta`;
const digits = (n: number) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');

/** A lead on the fake Meta. Nothing tells the CRM about it yet. */
async function metaLead(request: APIRequestContext, pageId: string, formId: string) {
  const id = `9${digits(14)}`;
  const name = `Meta Person ${digits(8)}`;
  await request.post(`http://127.0.0.1:${GRAPH_PORT}/_leads`, {
    data: {
      id,
      page_id: pageId,
      form_id: formId,
      form_name: `Form ${formId}`,
      created_time: new Date().toISOString(),
      campaign_id: '2201',
      campaign_name: 'E2E campaign',
      adset_id: '4401',
      adset_name: 'E2E ad set',
      ad_id: '3301',
      ad_name: 'E2E ad',
      platform: 'ig',
      field_data: [
        { name: 'full_name', values: [name] },
        { name: 'phone_number', values: [`+88018${digits(8)}`] },
        { name: 'which_area?', values: ['Uttara'] },
      ],
    },
  });
  return { id, name };
}

async function notify(request: APIRequestContext, pageId: string, formId: string, id: string) {
  const raw = JSON.stringify({
    object: 'page',
    entry: [
      {
        id: pageId,
        changes: [
          { field: 'leadgen', value: { leadgen_id: id, page_id: pageId, form_id: formId } },
        ],
      },
    ],
  });
  const send = (signature: string) =>
    request.post(hook, {
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      data: Buffer.from(raw),
    });
  const good = `sha256=${createHmac('sha256', META_APP_SECRET).update(raw).digest('hex')}`;
  expect((await send(`sha256=${'0'.repeat(64)}`)).status()).toBe(401);
  expect((await send(good)).status()).toBe(200);
  expect((await send(good)).status()).toBe(200); // Meta may deliver twice
}

/** The worker imports in the background: search until the lead is there. */
async function openLead(page: Page, name: string) {
  const link = page.getByRole('link', { name, exact: true });
  await expect(async () => {
    await page.goto('/leads');
    await page.getByLabel('Search leads').fill(name);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(link).toHaveCount(1, { timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  await link.click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible({ timeout: 30_000 });
}

async function expectNoViolations(page: Page) {
  // Tables fade while they load; check the page once it has settled.
  await expect(page.locator('table[aria-busy="true"]')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
}

test('connect a page, receive a lead, recover a dropped one, map the form', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const pageId = `7${digits(12)}`;
  const formId = `6${digits(12)}`;
  await loginAs(page, ADMIN);

  await page.goto('/integrations/meta');
  await page.getByRole('button', { name: 'Connect a page' }).first().click();
  const connect = page.getByRole('dialog', { name: 'Connect a Facebook page' });
  await expectNoViolations(page);
  await connect.getByLabel('Page ID').fill(pageId);
  await connect.getByLabel('App ID').fill('8001');
  await connect.getByLabel('Access token').fill('EAAe2e-throwaway-token-000');
  await connect.getByRole('button', { name: 'Connect', exact: true }).click();
  const card = page.getByTestId(`meta-page-${pageId}`);
  await expect(card).toContainText('Connected', { timeout: 30_000 });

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
