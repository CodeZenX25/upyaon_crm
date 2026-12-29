import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN, API_PORT } from './support/accounts';
import { loginAs } from './support/auth';

const API = `http://localhost:${API_PORT}`;
const unique = (prefix: string) => `${prefix} ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
/** A valid Bangladesh mobile number that is different on every call. */
const phone = () => `0171${String(1_000_000 + Math.floor(Math.random() * 8_999_999))}`;

interface Site {
  /** http://127.0.0.1:<port>: the "customer website" that hosts the generated snippet. */
  origin: string;
  /** The same server reached under another host name = another origin. */
  otherOrigin: string;
  setBody: (html: string) => void;
  close: () => Promise<void>;
}

/** A tiny static website. The snippet is pasted into its page exactly as an admin would. */
async function startSite(): Promise<Site> {
  let body = '';
  const server: Server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Customer site</title></head><body><h1>Customer site</h1>${body}</body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    otherOrigin: `http://localhost:${port}`,
    setBody: (html) => {
      body = html;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Builds a form in the admin UI and returns the two generated snippets, read from the dialog. */
async function createForm(page: Page, name: string, origin: string) {
  await page.goto('/lead-forms');
  await expect(page.getByRole('heading', { name: 'Lead forms' })).toBeVisible();
  await page.getByRole('button', { name: 'New form' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New lead form' });
  await dialog.getByLabel(/^Form name/).fill(name);
  await dialog.getByLabel(/^Allowed websites/).fill(origin);
  await dialog.getByRole('button', { name: 'Create form' }).click();

  const snippet = page.getByRole('dialog', { name: `Code for ${name}` });
  await expect(snippet).toBeVisible();
  const html = await snippet.getByRole('textbox', { name: 'Plain HTML form' }).inputValue();
  await snippet.getByRole('tab', { name: 'Embed script' }).click();
  const embed = await snippet.getByRole('textbox', { name: 'Embed script' }).inputValue();
  await page.keyboard.press('Escape');
  await expect(snippet).toBeHidden();
  return { html, embed };
}

async function adminToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API}/api/auth/login`, {
    data: { email: ADMIN.email, password: ADMIN.password },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { data: { accessToken: string } }).data.accessToken;
}

interface LeadRow {
  id: string;
  name: string;
  source: string;
  sourceDetail: string | null;
  primaryPhone: string;
  consent: { marketing: boolean };
}
async function findLeads(request: APIRequestContext, number: string): Promise<LeadRow[]> {
  const token = await adminToken(request);
  const res = await request.get(`${API}/api/leads`, {
    params: { search: number },
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { data: { items: LeadRow[] } }).data.items;
}

test.describe('website lead capture', () => {
  test('the generated HTML snippet submits from an allowed site and the lead shows up in the CRM', async ({
    page,
    request,
  }) => {
    const site = await startSite();
    try {
      await loginAs(page, ADMIN);
      const name = unique('E2E plain form');
      const { html } = await createForm(page, name, site.origin);
      site.setBody(html);

      const number = phone();
      await page.goto(`${site.origin}/?utm_source=e2e&utm_campaign=spring&fbclid=IwAR-e2e`);
      await page.getByLabel('Full name', { exact: true }).fill('E2E Visitor');
      await page.getByLabel('Phone', { exact: true }).fill(number);
      await page.getByLabel(/I agree to be contacted/).check();
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(
        page.getByRole('heading', { name: 'Thank you! We will call you soon.' }),
      ).toBeVisible();

      // The lead is in the CRM, with its source, consent and ad attribution.
      const leads = await expect
        .poll(async () => (await findLeads(request, number)).length, { timeout: 15_000 })
        .toBe(1)
        .then(() => findLeads(request, number));
      const lead = leads[0] as LeadRow;
      expect(lead).toMatchObject({
        name: 'E2E Visitor',
        source: 'website',
        sourceDetail: name,
        consent: { marketing: true },
      });
      const token = await adminToken(request);
      const detail = (await (
        await request.get(`${API}/api/leads/${lead.id}`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).json()) as {
        data: {
          attribution: { firstTouch: { utmSource: string; utmCampaign: string; fbclid: string } };
        };
      };
      expect(detail.data.attribution.firstTouch).toMatchObject({
        utmSource: 'e2e',
        utmCampaign: 'spring',
        fbclid: 'IwAR-e2e',
      });

      // The admin list counts it.
      await page.goto('/lead-forms');
      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(row.getByRole('cell', { name: /^(Submissions )?1$/ })).toBeVisible();
    } finally {
      await site.close();
    }
  });

  test('the embed script draws the form and submits it', async ({ page, request }) => {
    const site = await startSite();
    try {
      await loginAs(page, ADMIN);
      const { embed } = await createForm(page, unique('E2E embed form'), site.origin);
      site.setBody(embed);

      const number = phone();
      await page.goto(`${site.origin}/`);
      await page.getByLabel('Full name', { exact: true }).fill('Embed Visitor');
      await page.getByLabel('Phone', { exact: true }).fill(number);
      await page.getByLabel(/I agree to be contacted/).check();
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(page.getByRole('status')).toHaveText('Thank you! We will call you soon.');
      await expect
        .poll(async () => (await findLeads(request, number)).map((l) => l.name), {
          timeout: 15_000,
        })
        .toEqual(['Embed Visitor']);
    } finally {
      await site.close();
    }
  });

  test('a website that is not on the allowlist is refused and nothing is stored', async ({
    page,
    request,
  }) => {
    const site = await startSite();
    try {
      await loginAs(page, ADMIN);
      const { html } = await createForm(page, unique('E2E locked form'), site.origin);
      site.setBody(html);

      const number = phone();
      await page.goto(`${site.otherOrigin}/`); // same server, another origin
      await page.getByLabel('Full name', { exact: true }).fill('Wrong Site');
      await page.getByLabel('Phone', { exact: true }).fill(number);
      await page.getByLabel(/I agree to be contacted/).check();
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(
        page.getByRole('heading', { name: 'This page is not allowed to use this form' }),
      ).toBeVisible();
      expect(await findLeads(request, number)).toHaveLength(0);
    } finally {
      await site.close();
    }
  });

  test('without the consent tick the server still refuses, and the bot trap is silent', async ({
    page,
    request,
  }) => {
    const site = await startSite();
    try {
      await loginAs(page, ADMIN);
      const { html } = await createForm(page, unique('E2E consent form'), site.origin);
      site.setBody(html);

      // 1. A client that skips the browser's own "required" check (a script, a bot).
      const noConsent = phone();
      await page.goto(`${site.origin}/`);
      await page.getByLabel('Full name', { exact: true }).fill('No Consent');
      await page.getByLabel('Phone', { exact: true }).fill(noConsent);
      await page.evaluate(() => document.querySelector('form')?.setAttribute('novalidate', ''));
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(page.getByRole('heading', { name: 'Consent is required' })).toBeVisible();
      expect(await findLeads(request, noConsent)).toHaveLength(0);

      // 2. A bot fills the hidden field: it is told "thanks", and nothing is stored.
      const botPhone = phone();
      await page.goto(`${site.origin}/`);
      await page.getByLabel('Full name', { exact: true }).fill('Bot');
      await page.getByLabel('Phone', { exact: true }).fill(botPhone);
      await page.getByLabel(/I agree to be contacted/).check();
      await page.evaluate(() => {
        const trap = document.querySelector<HTMLInputElement>('input[name="company_website"]');
        if (trap) trap.value = 'https://spam.example';
      });
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(
        page.getByRole('heading', { name: 'Thank you! We will call you soon.' }),
      ).toBeVisible();
      expect(await findLeads(request, botPhone)).toHaveLength(0);
    } finally {
      await site.close();
    }
  });
});

test.describe('hostile text in form settings and submissions', () => {
  test('is shown as text by both snippets and by the CRM, and never runs', async ({
    page,
    request,
  }) => {
    const site = await startSite();
    // Any payload that executes sets this; a dialog would also be a failure.
    const payload = (where: string) => `"><img src=x onerror="window.__xss='${where}'">`;
    const ran = () => page.evaluate(() => (window as { __xss?: string }).__xss ?? null);
    const dialogs: string[] = [];
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    try {
      const auth = { authorization: `Bearer ${await adminToken(request)}` };
      const name = `${unique('XSS')} ${payload('name')}`;
      const created = await request.post(`${API}/api/lead-forms`, {
        headers: auth,
        data: {
          name,
          consentText: `I agree </label>${payload('consent')}`,
          fields: [
            { key: 'name', label: `Name ${payload('label')}`, required: true },
            { key: 'phone', label: 'Phone', required: true },
          ],
          thankYouMessage: `Thanks ${payload('thanks')}`,
          allowedOrigins: [site.origin],
        },
      });
      expect(created.status()).toBe(201);
      const { id } = ((await created.json()) as { data: { id: string } }).data;
      const snippets = (
        (await (
          await request.get(`${API}/api/lead-forms/${id}/snippets`, { headers: auth })
        ).json()) as { data: { html: string; embed: string } }
      ).data;

      for (const snippet of [snippets.html, snippets.embed]) {
        site.setBody(snippet);
        const number = phone();
        await page.goto(`${site.origin}/`);
        await expect(page.getByText(`Name ${payload('label')}`)).toBeVisible();
        await expect(page.getByText(payload('consent'))).toBeVisible();
        await page.getByRole('textbox').first().fill(payload('visitor'));
        await page.getByLabel('Phone', { exact: true }).fill(number);
        await page.getByRole('checkbox').check();
        await page.getByRole('button', { name: 'Send' }).click();
        await expect(page.getByText(`Thanks ${payload('thanks')}`)).toBeVisible();
        expect(await ran()).toBeNull();
        await expect
          .poll(async () => (await findLeads(request, number)).map((l) => l.name), {
            timeout: 15_000,
          })
          .toEqual([payload('visitor')]);
      }

      await loginAs(page, ADMIN);
      await page.goto('/lead-forms');
      await expect(page.getByText(name)).toBeVisible({ timeout: 30_000 });
      expect(await ran()).toBeNull();
      expect(dialogs).toEqual([]);
    } finally {
      await site.close();
    }
  });
});

test.describe('CSV lead import', () => {
  test('maps columns, previews errors from a dry run, then imports', async ({ page, request }) => {
    await loginAs(page, ADMIN);
    const good = phone();
    const dup = phone();
    const csv = [
      'Customer,Mobile,Mail',
      `Rahim Uddin,${good},rahim@example.com`,
      `Karima Akter,${dup},`,
      `Karima Again,${dup},k@example.com`, // same phone again
      'No Phone,12,', // bad phone
      `,${phone()},`, // no name
    ].join('\n');

    await page.goto('/leads/import');
    await page.getByLabel('CSV file').setInputFiles({
      name: 'leads.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    });
    await expect(page.getByRole('heading', { name: 'Match the columns' })).toBeVisible();
    await page.getByLabel(/^Name/).selectOption('Customer');
    await page.getByLabel(/^Phone \(/).selectOption('Mobile');
    await page.getByLabel('Email').selectOption('Mail');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.getByRole('button', { name: 'Check the file' }).click();

    // The preview is the server's dry run: nothing is stored yet.
    await expect(page.getByRole('heading', { name: 'What will happen' })).toBeVisible();
    const summary = page.getByTestId('import-summary');
    await expect(summary).toContainText('New leads2');
    await expect(summary).toContainText('Duplicates1');
    await expect(summary).toContainText('With problems2');
    await expect(page.getByText('This phone number is not valid.')).toBeVisible();
    await expect(page.getByText('This is required.')).toBeVisible();
    expect(await findLeads(request, good)).toHaveLength(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download error report' }).click();
    expect((await download).suggestedFilename()).toBe('lead-import-errors.csv');

    await page.getByRole('button', { name: 'Import 3 leads' }).click();
    await expect(
      page.getByText('Import finished: 2 new, 1 merged into existing leads.'),
    ).toBeVisible();
    const leads = await findLeads(request, dup);
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ name: 'Karima Akter', source: 'import' });
    expect(await findLeads(request, good)).toHaveLength(1);
  });
});
