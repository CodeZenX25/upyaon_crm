import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN, AGENT, API_PORT } from './support/accounts';
import { loginAs } from './support/auth';
import { expectNoViolations } from './support/meta';

const API = `http://localhost:${API_PORT}`;
const PAGES = [
  '/',
  '/leads',
  '/leads/import',
  '/projects',
  '/lead-forms',
  '/integrations/meta',
  '/integrations/meta/forms',
  '/assignment',
  '/admin/users',
  '/notifications',
];

test.skip(({ isMobile }) => !isMobile, 'phone and tablet layout only');

/** A lead and a project whose names are long enough to push a careless layout off the screen. */
async function seed(request: APIRequestContext) {
  const login = await request.post(`${API}/api/auth/login`, {
    data: { email: ADMIN.email, password: ADMIN.password },
  });
  const { accessToken } = ((await login.json()) as { data: { accessToken: string } }).data;
  const headers = { authorization: `Bearer ${accessToken}` };
  const digits = String(1_000_000 + Math.floor(Math.random() * 8_999_999));
  const post = async (path: string, data: object) => {
    const res = await request.post(`${API}${path}`, { headers, data });
    expect(res.status()).toBe(201);
    return ((await res.json()) as { data: { id?: string; lead?: { id: string } } }).data;
  };
  const { lead } = await post('/api/leads', {
    name: `Mohammad${'Abdurrahman'.repeat(5)}`,
    phones: [`0191${digits}`],
    source: 'manual',
  });
  const { id: project } = await post('/api/projects', {
    name: `Tower${digits}${'Bashundhara'.repeat(5)}`,
    type: 'RESIDENTIAL',
    location: { city: 'Dhaka', area: 'Bashundhara Residential Area' },
  });
  return [`/leads/${lead?.id}`, `/projects/${project}`];
}

/** Nothing sticks out: neither the page nor any table needs sideways scrolling. */
async function expectFits(page: Page, width: number, where: string) {
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.locator('table[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  const found = await page.evaluate((w) => {
    const wide = [...document.querySelectorAll('[role="region"]:has(table), [role="dialog"]')]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => `${e.getAttribute('aria-label') ?? e.id}: ${e.scrollWidth} > ${e.clientWidth}`);
    const root = document.documentElement.scrollWidth;
    return root > w ? [`page: ${root} > ${w}`, ...wide] : wide;
  }, width);
  expect(found, where).toEqual([]);
}

for (const { width, height, locale } of [
  { width: 320, height: 640, locale: 'en' },
  { width: 390, height: 844, locale: 'bn' },
  { width: 768, height: 1024, locale: 'bn' },
]) {
  test(`every screen fits a ${width}px wide display (${locale})`, async ({
    page,
    request,
    context,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const details = await seed(request);
    await page.setViewportSize({ width, height });
    await loginAs(page, ADMIN);
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL as string }]);
    for (const path of [...PAGES, ...details]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
      await expectFits(page, width, path);
    }
  });
}

test('dialogs fit a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await loginAs(page, ADMIN);
  for (const [path, button] of [
    ['/admin/users', 'New user'],
    ['/projects', 'New project'],
    ['/lead-forms', 'New form'],
    ['/assignment', 'New rule'],
  ] as const) {
    await page.goto(path);
    await page.getByRole('button', { name: button }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectFits(page, 320, button);
  }
});

test('the bottom bar keeps five entries and "More" opens the rest', async ({ page }) => {
  await loginAs(page, ADMIN);
  const bar = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(bar.getByRole('listitem')).toHaveCount(5);
  await bar.getByRole('button', { name: 'More' }).click();
  const sheet = page.getByRole('dialog', { name: 'More' });
  await expect(sheet.getByRole('link', { name: 'Users' })).toBeVisible();
  await expectNoViolations(page);
  await sheet.getByRole('link', { name: 'Assignment' }).click();
  await expect(page).toHaveURL('/assignment');
  await expect(sheet).toBeHidden();
});

test('an agent, with few entries, gets no "More" button', async ({ page }) => {
  await loginAs(page, AGENT);
  const bar = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(bar.getByRole('link', { name: 'Leads', exact: true })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'More' })).toHaveCount(0);
});

test('cards show the column labels and can be sorted', async ({ page }) => {
  await loginAs(page, ADMIN);
  await page.goto('/admin/users');
  await expect(page.getByRole('cell', { name: `Email ${ADMIN.email}` })).toBeVisible({
    timeout: 30_000,
  });
  const sorted = page.waitForRequest((r) => /\/api\/users\?.*sort=-name/.test(r.url()));
  await page.getByLabel('Sort by', { exact: true }).selectOption('-name');
  await sorted;
});
