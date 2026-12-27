// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { MetaConnection, MetaForm, MetaHealth, Permission } from '@re-crm/shared';
import { ApiClientError } from '../../lib/api/client';
import { renderWithIntl } from '../../test/intl';

const auth = vi.hoisted(() => ({
  value: {} as { api: Record<string, unknown>; can: (p: string) => boolean },
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => auth.value }));

import { MetaFormsPage } from './forms-page';
import { MetaHealthPage } from './health-page';
import { MetaTokenAlert } from './token-alert';

const ADMIN: Permission[] = ['campaign:read', 'campaign:manage', 'settings:manage'];
const TOKEN = 'EAAtest-token-0123456789';
const page = <T,>(items: T[]) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  totalPages: 1,
});
const connection = (over: Partial<MetaConnection> = {}): MetaConnection => ({
  id: 'c1',
  pageId: '7001',
  pageName: 'Dhaka Homes',
  appId: '8001',
  status: 'active',
  tokenExpiresAt: null,
  tokenExpiringSoon: false,
  tokenCheckedAt: null,
  scopes: [],
  webhookSubscribed: true,
  lastReconciledAt: null,
  lastRun: {
    status: 'completed',
    startedAt: '2026-12-20T00:00:00.000Z',
    finishedAt: '2026-12-20T00:00:05.000Z',
    formsChecked: 1,
    leadsChecked: 12,
    missing: 2,
    errorCode: null,
  },
  ...over,
});
const health = (over: Partial<MetaHealth> = {}): MetaHealth => ({
  missingConfig: [],
  webhookUrl: 'https://api.example.com/api/webhooks/meta',
  connections: [connection()],
  lastEvent: {
    receivedAt: '2026-12-20T00:00:00.000Z',
    status: 'processed',
    origin: 'webhook',
    formId: '6001',
  },
  pendingJobs: 0,
  failedJobs: 1,
  ...over,
});
const job = {
  id: 'j1',
  leadgenId: '9001',
  error: 'NO_VALID_PHONE',
  attempts: 1,
  failedAt: '2026-12-20T00:00:00.000Z',
};
const form: MetaForm = {
  id: 'f1',
  formId: '6001',
  pageId: '7001',
  name: 'Booking form',
  questions: [
    { key: 'full_name', label: 'Full name' },
    { key: 'phone_number', label: 'Phone number' },
    { key: 'kothay?', label: null },
  ],
  mapping: { name: 'full_name' },
  reviewed: false,
  consentMarketing: false,
  consentWhatsapp: false,
  updatedAt: '2026-12-20T00:00:00.000Z',
};
function setup(api: Record<string, unknown> = {}, perms: Permission[] = ADMIN) {
  auth.value = {
    api: {
      metaHealth: vi.fn().mockResolvedValue(health()),
      listMetaFailedJobs: vi.fn().mockResolvedValue(page([job])),
      ...api,
    },
    can: (p) => perms.includes(p as Permission),
  };
}

describe('MetaHealthPage', () => {
  it('shows the connection, the last event, the daily check and failed leads', async () => {
    setup();
    renderWithIntl(<MetaHealthPage />);
    expect(screen.getByRole('status')).toBeTruthy(); // loading
    expect(await screen.findByText('Dhaka Homes')).toBeTruthy();
    expect(screen.getByText(/12 leads checked on 1 form\. 2 were missing/)).toBeTruthy();
    expect(screen.getByText(/Imported, from the webhook/)).toBeTruthy();
    expect(screen.getByText('https://api.example.com/api/webhooks/meta')).toBeTruthy();
    expect(await screen.findByText('9001')).toBeTruthy();
    expect(screen.getByText(/No valid phone number/)).toBeTruthy();
  });

  it('retries one lead or all, and starts a check', async () => {
    const retryMetaJobs = vi.fn().mockResolvedValue({ retried: 1 });
    const reconcileMetaPage = vi.fn().mockResolvedValue(null);
    setup({ retryMetaJobs, reconcileMetaPage });
    renderWithIntl(<MetaHealthPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry lead 9001' }));
    await waitFor(() => expect(retryMetaJobs).toHaveBeenCalledWith('j1'));
    const all = await screen.findByRole('button', { name: 'Retry all' });
    await waitFor(() => expect(all).toHaveProperty('disabled', false));
    await userEvent.click(all);
    await waitFor(() => expect(retryMetaJobs).toHaveBeenLastCalledWith(undefined));
    await userEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(reconcileMetaPage).toHaveBeenCalledWith('c1');
  });

  it('people without the admin permission can look but not act', async () => {
    setup({}, ['campaign:read']);
    renderWithIntl(<MetaHealthPage />);
    expect(await screen.findByText('9001')).toBeTruthy();
    for (const name of [/Retry/, 'Check now', 'Replace token', 'Disconnect', 'Connect a page'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('connects a page: checks the input, hides the token, shows what the API answers', async () => {
    const connectMetaPage = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError('META_TOKEN_REJECTED', 'x', 422))
      .mockResolvedValue(connection());
    setup({
      metaHealth: vi.fn().mockResolvedValue(health({ connections: [], lastEvent: null })),
      connectMetaPage,
    });
    renderWithIntl(<MetaHealthPage />);
    expect(await screen.findByText('No page is connected')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Connect a page' }));
    const dialog = within(screen.getByRole('dialog'));
    const submit = () => userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
    await userEvent.type(dialog.getByLabelText('Page ID'), 'my page');
    await submit();
    expect(connectMetaPage).not.toHaveBeenCalled();
    expect(dialog.getAllByText('Enter the number only.')).toHaveLength(2);
    await userEvent.clear(dialog.getByLabelText('Page ID'));
    await userEvent.type(dialog.getByLabelText('Page ID'), '7001');
    await userEvent.type(dialog.getByLabelText('App ID'), '8001');
    const token = dialog.getByLabelText('Access token');
    expect(token.getAttribute('type')).toBe('password');
    await userEvent.type(token, TOKEN);
    await submit();
    expect((await dialog.findByRole('alert')).textContent).toContain('Meta did not accept this');
    await submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(connectMetaPage).toHaveBeenLastCalledWith({
      pageId: '7001',
      appId: '8001',
      accessToken: TOKEN,
    });
  });

  it('disconnects only after a confirmation', async () => {
    const disconnectMetaPage = vi.fn().mockResolvedValue(null);
    setup({ disconnectMetaPage });
    renderWithIntl(<MetaHealthPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(disconnectMetaPage).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(disconnectMetaPage).toHaveBeenCalledWith('c1'));
  });

  it('explains missing settings, a dead token and a load error', async () => {
    setup({
      metaHealth: vi.fn().mockResolvedValue(
        health({
          missingConfig: ['META_APP_SECRET'],
          connections: [
            connection({
              status: 'invalid',
              webhookSubscribed: false,
              lastRun: { ...connection().lastRun!, status: 'failed', errorCode: 'RATE_LIMITED' },
            }),
          ],
        }),
      ),
    });
    const { unmount } = renderWithIntl(<MetaHealthPage />);
    expect(await screen.findByText(/Missing settings: META_APP_SECRET/)).toBeTruthy();
    expect(screen.getByText('Token not accepted')).toBeTruthy();
    expect(screen.getByText('Meta is limiting requests')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect a page' })).toBeNull();
    unmount();

    const metaHealth = vi.fn().mockRejectedValue(new ApiClientError('INTERNAL_ERROR', 'x', 500));
    setup({ metaHealth });
    renderWithIntl(<MetaHealthPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(metaHealth).toHaveBeenCalledTimes(2));
  });
});

describe('MetaFormsPage', () => {
  it('maps questions, refuses a missing or repeated one, and saves', async () => {
    const updateMetaForm = vi.fn().mockResolvedValue(form);
    setup({ listMetaForms: vi.fn().mockResolvedValue(page([form])), updateMetaForm });
    renderWithIntl(<MetaFormsPage />);
    expect(await screen.findByText('Automatic guess')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Booking form' }));
    const dialog = within(screen.getByRole('dialog'));
    const save = () => userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByTestId('kept-questions').textContent).toContain('Phone number, kothay?');
    await save();
    expect(dialog.getByText(/Choose the question that asks for the phone/)).toBeTruthy();
    const phone = dialog.getByLabelText(/^Phone/);
    await userEvent.selectOptions(phone, 'full_name');
    await save();
    expect(dialog.getAllByText(/already used for another field/)).toHaveLength(2);
    expect(updateMetaForm).not.toHaveBeenCalled();
    await userEvent.selectOptions(phone, 'phone_number');
    await userEvent.selectOptions(dialog.getByLabelText('Preferred location'), 'kothay?');
    await userEvent.click(dialog.getByLabelText(/contacted for marketing/));
    await save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(updateMetaForm).toHaveBeenCalledWith('f1', {
      mapping: { name: 'full_name', phone: 'phone_number', locationPreference: 'kothay?' },
      consentMarketing: true,
      consentWhatsapp: false,
    });
  });

  it('shows an empty state, and no edit button without permission', async () => {
    setup({ listMetaForms: vi.fn().mockResolvedValue(page([])) });
    const { unmount } = renderWithIntl(<MetaFormsPage />);
    expect(await screen.findByText('No forms yet')).toBeTruthy();
    unmount();
    setup({ listMetaForms: vi.fn().mockResolvedValue(page([form])) }, ['campaign:read']);
    renderWithIntl(<MetaFormsPage />);
    expect(await screen.findByText('Booking form')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });
});

describe('MetaTokenAlert', () => {
  it('warns administrators only, and only when there is something to do', async () => {
    const metaHealth = vi.fn().mockResolvedValue(
      health({
        connections: [
          connection(),
          connection({ id: 'c2', pageName: 'Old Page', status: 'invalid' }),
          connection({
            id: 'c3',
            pageName: 'Soon Page',
            tokenExpiringSoon: true,
            tokenExpiresAt: '2027-01-05T00:00:00.000Z',
          }),
        ],
      }),
    );
    setup({ metaHealth }, ['campaign:read']);
    const { unmount } = renderWithIntl(<MetaTokenAlert />);
    expect(metaHealth).not.toHaveBeenCalled();
    unmount();
    setup({ metaHealth });
    renderWithIntl(<MetaTokenAlert />);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]?.textContent).toContain('no longer accepts the access token of Old Page');
    expect(alerts[1]?.textContent).toContain('Soon Page expires on January 5, 2027');
  });
});
