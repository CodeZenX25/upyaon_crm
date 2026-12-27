import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { API_PORT, GRAPH_PORT, META_APP_SECRET } from './accounts';

const hook = `http://localhost:${API_PORT}/api/webhooks/meta`;
export const digits = (n: number) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');

/** A lead on the fake Meta. Nothing tells the CRM about it yet. */
export async function metaLead(
  request: APIRequestContext,
  pageId: string,
  formId: string,
  ad = { id: '3301', name: 'E2E ad' },
) {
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
      ad_id: ad.id,
      ad_name: ad.name,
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

export async function notify(
  request: APIRequestContext,
  pageId: string,
  formId: string,
  id: string,
) {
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
export async function openLead(page: Page, name: string) {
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

export async function expectNoViolations(page: Page) {
  // Tables fade while they load; check the page once it has settled.
  await expect(page.locator('table[aria-busy="true"]')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
}

/** Connects a page in the UI, as an admin who is signed in. */
export async function connectPage(page: Page, pageId: string) {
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
  return card;
}
