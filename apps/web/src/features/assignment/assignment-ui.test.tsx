// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSourceRow,
  Notification,
  Permission,
  PublicUser,
  SourceRule,
  UnmatchedSource,
} from '@re-crm/shared';
import { ApiClientError } from '../../lib/api/client';
import { toDay } from '../../lib/day';
import { renderWithIntl } from '../../test/intl';

const auth = vi.hoisted(() => ({
  value: {} as { api: Record<string, unknown>; can: (p: string) => boolean },
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => auth.value }));
vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

import { NotificationBell } from '../notifications/bell';
import { NotificationsPage } from '../notifications/notifications-page';
import { LeaveDialog } from '../users/leave-dialog';
import { AgentSources } from './agent-sources';
import { AssignmentPage } from './assignment-page';

const A1 = '64b0000000000000000000a1';
const page = <T,>(items: T[]) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  totalPages: 1,
});
const rule = (over: Partial<SourceRule> = {}): SourceRule => ({
  id: 'r1',
  matchType: 'AD',
  metaId: '3301',
  metaName: 'Lake view ad',
  agentId: A1,
  agentName: 'Agent One',
  agentState: 'available',
  priority: 100,
  active: true,
  fallback: 'MANAGER',
  validFrom: null,
  validTo: null,
  createdBy: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  canEdit: true,
  ...over,
});
const unmatched: UnmatchedSource = {
  matchType: 'AD',
  metaId: '3399',
  name: 'New ad',
  campaignName: 'Winter',
  leads: 5,
  unassigned: 3,
  lastLeadAt: '2026-12-20T00:00:00.000Z',
};
const agent = { id: A1, name: 'Agent One', roles: ['AGENT'], status: 'active' } as PublicUser;

const base = () => ({
  assignmentConfig: vi.fn().mockResolvedValue({ enabled: true }),
  listSourceRules: vi.fn().mockResolvedValue(page([rule()])),
  listUnmatchedSources: vi.fn().mockResolvedValue(page([unmatched])),
  listKnownSources: vi
    .fn()
    .mockResolvedValue([{ metaId: '3302', name: 'Known ad', campaignName: 'Winter' }]),
  listUsers: vi.fn().mockResolvedValue(page([agent])),
  createSourceRule: vi.fn().mockResolvedValue(rule()),
  updateSourceRule: vi.fn().mockResolvedValue(rule()),
  deleteSourceRule: vi.fn().mockResolvedValue(null),
  assignExistingLeads: vi.fn(),
});
let api: ReturnType<typeof base>;
const setAuth = (value: Record<string, unknown>, perms: Permission[] = ['lead:assign']) => {
  auth.value = { api: value, can: (p) => perms.includes(p as Permission) };
};
beforeEach(() => {
  api = base();
  setAuth(api);
});
/** The agents load after the dialog opens. */
const chooseAgent = async (dialog: HTMLElement) => {
  await within(dialog).findByRole('option', { name: 'Agent One' });
  await userEvent.selectOptions(within(dialog).getByLabelText(/^Agent/), A1);
};

describe('rules table', () => {
  it('shows the rule, warns about an agent on leave and hides actions of other teams', async () => {
    api.listSourceRules.mockResolvedValue(
      page([
        rule({ agentState: 'on_leave' }),
        rule({
          id: 'r2',
          metaName: null,
          metaId: '55',
          canEdit: false,
          agentName: null,
          agentState: null,
        }),
      ]),
    );
    renderWithIntl(<AssignmentPage />);
    const mine = await screen.findByRole('row', { name: /Lake view ad/ });
    expect(mine).toHaveTextContent('On leave');
    expect(mine).toHaveTextContent('Give to the sales manager');
    const other = screen.getByRole('row', { name: /55/ });
    expect(other).toHaveTextContent('Agent in another team');
    expect(within(other).queryByRole('button')).toBeNull();
  });

  it('says when automatic assignment is switched off', async () => {
    api.assignmentConfig.mockResolvedValue({ enabled: false });
    renderWithIntl(<AssignmentPage />);
    expect(await screen.findByText(/Automatic assignment is switched off/)).toBeInTheDocument();
  });

  it('turns a rule off and deletes it only after a confirmation', async () => {
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Turn off the rule for Lake view ad' }),
    );
    expect(api.updateSourceRule).toHaveBeenCalledWith('r1', { active: false });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete the rule for Lake view ad' }),
    );
    expect(api.deleteSourceRule).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(api.deleteSourceRule).toHaveBeenCalledWith('r1'));
  });

  it('shows an error with a retry', async () => {
    api.listSourceRules.mockRejectedValue(new ApiClientError('INTERNAL_ERROR', 'x', 500));
    renderWithIntl(<AssignmentPage />);
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeInTheDocument();
  });
});

describe('rule dialog', () => {
  const open = async () => {
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(screen.getByRole('button', { name: 'New rule' }));
    return screen.findByRole('dialog');
  };

  it('creates a rule for a known ad, valid until the end of the last day', async () => {
    const dialog = await open();
    await within(dialog).findByRole('option', { name: 'Known ad · Winter' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Source'), '3302');
    await chooseAgent(dialog);
    await userEvent.type(within(dialog).getByLabelText(/Valid until/), '2026-12-31');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.createSourceRule).toHaveBeenCalledWith({
        matchType: 'AD',
        metaId: '3302',
        metaName: 'Known ad',
        agentId: A1,
        priority: 100,
        active: true,
        fallback: 'ROUND_ROBIN',
        validFrom: null,
        validTo: new Date('2026-12-31T23:59:59.999').toISOString(),
      }),
    );
  });

  it('takes a typed ID and explains what is wrong with it', async () => {
    const dialog = await open();
    await within(dialog).findByRole('option', { name: 'Known ad · Winter' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Source'), 'Enter an ID');
    const id = within(dialog).getByLabelText(/^ID/);
    await userEvent.type(id, 'my ad');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(/Enter a Meta ID/)).toBeInTheDocument();
    expect(within(dialog).getByText('Choose an agent.')).toBeInTheDocument();
    expect(api.createSourceRule).not.toHaveBeenCalled();

    await userEvent.clear(id);
    await userEvent.type(id, 'ag:777');
    await chooseAgent(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.createSourceRule).toHaveBeenCalledWith(
        expect.objectContaining({ metaId: '777', metaName: null }),
      ),
    );
  });

  it('keeps the values and shows the message when the server refuses', async () => {
    api.updateSourceRule.mockRejectedValue(new ApiClientError('FORBIDDEN', 'x', 403));
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit the rule for Lake view ad' }),
    );
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Source')).toHaveValue('3301');
  });
});

describe('unmatched sources', () => {
  it('starts a rule for the source', async () => {
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Create rule for New ad' }));
    const dialog = await screen.findByRole('dialog');
    await chooseAgent(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.createSourceRule).toHaveBeenCalledWith(
        expect.objectContaining({ matchType: 'AD', metaId: '3399', metaName: 'New ad' }),
      ),
    );
  });

  it('counts first and assigns only after the confirmation', async () => {
    api.assignExistingLeads
      .mockResolvedValueOnce({ dryRun: true, matched: 3, assigned: 0 })
      .mockResolvedValueOnce({ dryRun: false, matched: 3, assigned: 3 });
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Assign waiting leads of New ad' }),
    );
    const dialog = await screen.findByRole('dialog');
    await chooseAgent(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Count the leads' }));
    expect(await within(dialog).findByText('3 leads will go to Agent One.')).toBeInTheDocument();
    const sent = { matchType: 'AD', metaId: '3399', agentId: A1 };
    expect(api.assignExistingLeads.mock.calls).toEqual([[{ ...sent, dryRun: true }]]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign 3 leads' }));
    await waitFor(() =>
      expect(api.assignExistingLeads).toHaveBeenLastCalledWith({ ...sent, dryRun: false }),
    );
  });

  it('has nothing to confirm when no lead is waiting', async () => {
    api.assignExistingLeads.mockResolvedValue({ dryRun: true, matched: 0, assigned: 0 });
    renderWithIntl(<AssignmentPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Assign waiting leads of New ad' }),
    );
    const dialog = await screen.findByRole('dialog');
    await chooseAgent(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Count the leads' }));
    expect(await within(dialog).findByText(/No leads are waiting/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Assign 0 leads' })).toBeDisabled();
  });
});

describe('dashboard breakdown', () => {
  const row: AgentSourceRow = {
    agentId: null,
    agentName: null,
    sourceId: '3301',
    sourceName: 'Lake view ad',
    leads: 8,
    qualified: 4,
    siteVisits: 2,
  };
  it('is not shown, or requested, without the report permission', () => {
    const agentSourceReport = vi.fn();
    setAuth({ agentSourceReport }, ['lead:read']);
    const { container } = renderWithIntl(<AgentSources />);
    expect(container).toBeEmptyDOMElement();
    expect(agentSourceReport).not.toHaveBeenCalled();
  });

  it('shows the numbers and regroups', async () => {
    const agentSourceReport = vi.fn().mockResolvedValue(page([row]));
    setAuth({ agentSourceReport }, ['report:read']);
    renderWithIntl(<AgentSources />);
    const cells = within(await screen.findByRole('row', { name: /Lake view ad/ }))
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(cells).toEqual(['Unassigned', 'Lake view ad3301', '8', '4', '2']);
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'CAMPAIGN');
    await waitFor(() =>
      expect(agentSourceReport).toHaveBeenLastCalledWith(
        expect.objectContaining({ by: 'CAMPAIGN', days: '30' }),
        expect.anything(),
      ),
    );
  });
});

describe('notifications', () => {
  const note = (over: Partial<Notification> = {}): Notification => ({
    id: 'n1',
    type: 'lead.assigned',
    leadId: 'l1',
    leadName: 'New Person',
    count: 1,
    sourceName: 'Lake view ad',
    agentName: null,
    fallback: null,
    read: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    ...over,
  });

  it('shows the number of unread ones in the header', async () => {
    setAuth({ listNotifications: vi.fn().mockResolvedValue({ ...page([]), unread: 120 }) }, []);
    renderWithIntl(<NotificationBell />);
    expect(
      await screen.findByRole('link', { name: 'Notifications, 120 unread' }),
    ).toHaveTextContent('99+');
  });

  it('explains both kinds and marks everything as read', async () => {
    const listNotifications = vi.fn().mockResolvedValue({
      ...page([
        note(),
        note({
          id: 'n2',
          type: 'lead.rule_fallback',
          leadId: null,
          leadName: null,
          count: 4,
          agentName: 'Agent One',
          fallback: 'MANAGER',
        }),
      ]),
      unread: 2,
    });
    const markNotificationsRead = vi.fn().mockResolvedValue(null);
    setAuth({ listNotifications, markNotificationsRead }, []);
    renderWithIntl(<NotificationsPage />);
    expect(await screen.findByText('You have a new lead')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New Person' })).toHaveAttribute('href', '/leads/l1');
    expect(
      screen.getByText('Agent One is away. 4 leads were given to the sales manager.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(markNotificationsRead).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(listNotifications).toHaveBeenCalledTimes(2));
  });
});

describe('leave', () => {
  const show = (over: Partial<PublicUser> = {}) => {
    const setLeave = vi.fn().mockResolvedValue(agent);
    const onSaved = vi.fn();
    setAuth({ setLeave });
    renderWithIntl(
      <LeaveDialog user={{ ...agent, ...over }} onClose={vi.fn()} onSaved={onSaved} />,
    );
    return { setLeave, onSaved };
  };

  it('needs a day that is not in the past', async () => {
    const { setLeave, onSaved } = show();
    const day = screen.getByLabelText(/Last day of leave/);
    await userEvent.type(day, '2020-01-01');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Choose today or a later day.')).toBeInTheDocument();
    expect(setLeave).not.toHaveBeenCalled();

    const today = toDay(new Date().toISOString());
    await userEvent.clear(day);
    await userEvent.type(day, today);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(setLeave).toHaveBeenCalledWith(A1, {
      until: new Date(`${today}T23:59:59.999`).toISOString(),
    });
  });

  it('ends a leave', async () => {
    const { setLeave } = show({ onLeaveUntil: '2099-01-01T00:00:00.000Z' });
    await userEvent.click(screen.getByRole('button', { name: 'End leave now' }));
    expect(setLeave).toHaveBeenCalledWith(A1, { until: null });
  });
});
