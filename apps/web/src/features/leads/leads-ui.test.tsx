// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api/client';
import { renderWithIntl } from '../../test/intl';

const auth = vi.hoisted(() => ({
  value: {} as { api: Record<string, unknown>; can: (p: string) => boolean },
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => auth.value }));

import { LeadDetailPage } from './lead-detail-page';
import { LeadsPage } from './leads-page';

const XSS = '<img src=x onerror=alert(1)>';
const AT = '2026-12-13T09:15:00.000Z';
const lead = {
  id: '64b000000000000000000001',
  name: XSS,
  primaryPhone: '+8801731000137',
  phones: [{ e164: '+8801731000137', isPrimary: true }],
  emails: [],
  source: 'meta_lead_import',
  sourceDetail: 'Campaign A',
  stage: 'new',
  tags: [],
  locationPreference: null,
  budgetMax: 6000000,
  flatSize: null,
  consent: { marketing: false, whatsapp: false, source: 'meta_lead_form' },
  metaLeadId: '900',
  customFields: { 'question?': XSS },
  createdAt: AT,
};
const touch = { at: AT, source: 'meta_lead_import', campaignName: 'Campaign A', adId: '33' };

const setApi = (api: Record<string, unknown>) => {
  auth.value = { api, can: () => true };
};
const page = <T,>(items: T[]) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  totalPages: items.length ? 1 : 0,
});

describe('LeadsPage', () => {
  it('lists leads with links and searches', async () => {
    const listLeads = vi.fn().mockResolvedValue(page([lead]));
    setApi({ listLeads });
    renderWithIntl(<LeadsPage />);
    const link = await screen.findByRole('link', { name: XSS });
    expect(link.getAttribute('href')).toBe(`/leads/${lead.id}`);
    expect(document.querySelector('img')).toBeNull();
    await userEvent.type(screen.getByLabelText('Search leads'), ' 0173 ');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(listLeads.mock.lastCall?.[0]).toMatchObject({ search: '0173', sort: '-createdAt' });
  });

  it('shows the empty state', async () => {
    setApi({ listLeads: vi.fn().mockResolvedValue(page([])) });
    renderWithIntl(<LeadsPage />);
    expect(await screen.findByText('No leads yet')).toBeTruthy();
  });
});

describe('LeadDetailPage', () => {
  it('shows the lead, attribution, extra fields and notes as text', async () => {
    setApi({
      getLead: vi.fn().mockResolvedValue({
        lead,
        attribution: { firstTouch: touch, lastTouch: touch, touchpoints: [touch] },
      }),
      listLeadActivities: vi
        .fn()
        .mockResolvedValue(page([{ id: 'a1', occurredAt: AT, summary: `note ${XSS}` }])),
    });
    renderWithIntl(<LeadDetailPage leadId={lead.id} />);
    expect(await screen.findByRole('heading', { name: XSS })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'First attribution' }).textContent).toContain('33');
    expect(screen.queryByRole('region', { name: 'Latest attribution' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Lead details' }).textContent).toContain(
      'None recorded',
    );
    expect(await screen.findByText(`note ${XSS}`)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('shows a translated error with retry, not the server text', async () => {
    const getLead = vi.fn().mockRejectedValue(new ApiClientError('NOT_FOUND', 'raw text', 404));
    setApi({ getLead, listLeadActivities: vi.fn().mockResolvedValue(page([])) });
    renderWithIntl(<LeadDetailPage leadId="x" />);
    await userEvent.click(await screen.findByRole('button', { name: /try again|retry/i }));
    expect(screen.queryByText('raw text')).toBeNull();
    expect(getLead).toHaveBeenCalledTimes(2);
  });
});
