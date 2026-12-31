// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import en from '../../../messages/en.json';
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
  budgetMin: null,
  budgetMax: 6000000,
  flatSize: null,
  timeline: null,
  consent: { marketing: false, whatsapp: false, timestamp: null, source: null, formId: null },
  metaLeadId: '900',
  customFields: { 'question?': XSS },
  extraAnswers: [],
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

  it('shows consent, readable answers and the timeline with the person’s own words', async () => {
    const answer = (key: string, rawValue: string, field: string | null) => ({
      key,
      rawValue,
      label: key.replaceAll('_', ' '),
      value: rawValue.replaceAll('_', ' '),
      field,
    });
    setApi({
      getLead: vi.fn().mockResolvedValue({
        lead: {
          ...lead,
          timeline: 'within_3_months',
          consent: {
            marketing: true,
            whatsapp: false,
            timestamp: AT,
            source: 'meta_lead_form',
            formId: '600',
          },
          extraAnswers: [
            answer('আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?', '৩_মাসের_মধ্যে', 'timeline'),
            answer('which_floor?', 'Top_floor', null),
          ],
          customFields: { 'পুরোনো_প্রশ্ন?': 'পুরোনো_উত্তর' },
        },
        attribution: null,
      }),
      listLeadActivities: vi.fn().mockResolvedValue(page([])),
    });
    renderWithIntl(<LeadDetailPage leadId={lead.id} />);
    const details = (await screen.findByRole('region', { name: 'Lead details' })).textContent;
    expect(details).toContain('Within 3 months (form answer: ৩ মাসের মধ্যে)');
    expect(details).toContain('Meta lead form');
    expect(details).toContain('600');
    expect(details).not.toContain('None recorded');
    const extra = screen.getByRole('region', { name: 'Extra information' }).textContent;
    expect(extra).toContain('which floor?Top floor');
    expect(extra).toContain('পুরোনো প্রশ্ন?পুরোনো উত্তর');
    expect(document.body.textContent).not.toContain('_');
  });

  it.each(['America/New_York', 'UTC', undefined])(
    'shows dates in Asia/Dhaka when the surrounding time zone is %s',
    async (timeZone) => {
      const late = { ...lead, createdAt: '2026-12-13T20:30:00.000Z' }; // the 14th in Dhaka
      setApi({
        getLead: vi.fn().mockResolvedValue({ lead: late, attribution: null }),
        listLeadActivities: vi.fn().mockResolvedValue(page([])),
        listLeads: vi.fn().mockResolvedValue(page([late])),
      });
      const show = (ui: ReactElement) =>
        render(
          <NextIntlClientProvider
            locale="en"
            messages={en}
            onError={() => undefined}
            {...(timeZone ? { timeZone } : {})}
          >
            {ui}
          </NextIntlClientProvider>,
        );
      const { unmount } = show(<LeadDetailPage leadId={lead.id} />);
      expect(await screen.findByText(/Dec 14, 2026, 2:30\sAM/)).toBeTruthy();
      unmount();
      show(<LeadsPage />);
      expect(await screen.findByText('Dec 14, 2026')).toBeTruthy();
    },
  );

  it('shows a translated error with retry, not the server text', async () => {
    const getLead = vi.fn().mockRejectedValue(new ApiClientError('NOT_FOUND', 'raw text', 404));
    setApi({ getLead, listLeadActivities: vi.fn().mockResolvedValue(page([])) });
    renderWithIntl(<LeadDetailPage leadId="x" />);
    await userEvent.click(await screen.findByRole('button', { name: /try again|retry/i }));
    expect(screen.queryByText('raw text')).toBeNull();
    expect(getLead).toHaveBeenCalledTimes(2);
  });
});
