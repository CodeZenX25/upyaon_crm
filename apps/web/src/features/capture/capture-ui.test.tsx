// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeadForm, LeadImportSummary, Permission } from '@re-crm/shared';
import { ApiClientError } from '../../lib/api/client';
import { renderWithIntl } from '../../test/intl';

const auth = vi.hoisted(() => ({
  value: {} as { api: Record<string, unknown>; can: (p: string) => boolean },
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => auth.value }));
const download = vi.hoisted(() => vi.fn());
vi.mock('../inventory/download', () => ({ downloadTextFile: download }));

import { ImportLeadsPage } from './import-leads-page';
import { LeadFormDialog } from './lead-form-dialog';
import {
  defaultValues,
  leadFormResolver,
  toBody,
  toBodyInput,
  type LeadFormValues,
} from './lead-form-values';
import { SnippetDialog } from './snippet-dialog';

const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;

const form = (over: Partial<LeadForm> = {}): LeadForm => ({
  id: '64b000000000000000000001',
  formKey: 'lf_abcdefghijklmnopqrstuv',
  name: 'Landing page',
  status: 'active',
  projectId: null,
  fields: [
    { key: 'name', label: 'Full name', required: true },
    { key: 'phone', label: 'Phone', required: true },
  ],
  consentText: 'I agree to be contacted about this project.',
  consentWhatsapp: false,
  thankYouMessage: 'Thanks!',
  thankYouUrl: null,
  assignment: null,
  allowedOrigins: ['https://www.example.com'],
  captchaRequired: false,
  submissionCount: 0,
  lastSubmissionAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

function setAuth(perms: Permission[], api: Record<string, unknown> = {}) {
  auth.value = { api, can: (p) => perms.includes(p as Permission) };
}

const tv = (k: string) => k;
const values = (over: Partial<LeadFormValues> = {}): LeadFormValues => ({
  ...defaultValues(null, (k) => k, {
    consent: 'I agree to be contacted about this.',
    thanks: 'Thanks!',
  }),
  name: 'Landing',
  originsText: 'https://www.example.com\n\n https://shop.example.com/page ',
  ...over,
});

describe('form values', () => {
  it('turns the dialog values into a valid API body', () => {
    const body = toBody(values());
    expect(body.allowedOrigins).toEqual(['https://www.example.com', 'https://shop.example.com']);
    expect(body.fields.map((f) => f.key)).toEqual(['name', 'phone']);
    expect(body.projectId).toBeNull();
    expect(body.thankYouUrl).toBeNull();
  });

  it('keeps only the ticked optional fields and always requires name and phone', () => {
    const v = values();
    v.fields = v.fields.map((f) =>
      f.key === 'email' ? { ...f, enabled: true, required: true } : f,
    );
    const input = toBodyInput(v) as { fields: Array<{ key: string; required: boolean }> };
    expect(input.fields.map((f) => [f.key, f.required])).toEqual([
      ['name', true],
      ['phone', true],
      ['email', true],
    ]);
  });

  it('round-trips an existing form', () => {
    const f = form({
      projectId: '64b000000000000000000009',
      thankYouUrl: 'https://www.example.com/thanks',
      fields: [
        { key: 'name', label: 'Name', required: true },
        { key: 'phone', label: 'Phone', required: true },
        { key: 'message', label: 'Note', required: false },
      ],
    });
    const body = toBody(defaultValues(f, (k) => k, { consent: 'x', thanks: 'y' }));
    expect(body).toMatchObject({
      projectId: f.projectId,
      thankYouUrl: f.thankYouUrl,
      allowedOrigins: f.allowedOrigins,
    });
    expect(body.fields.map((x) => [x.key, x.label])).toEqual([
      ['name', 'Name'],
      ['phone', 'Phone'],
      ['message', 'Note'],
    ]);
  });

  it('the resolver reports problems on the right field', async () => {
    const resolver = leadFormResolver(tv);
    const bad = await resolver(
      values({
        name: '',
        originsText: '*',
        consentText: 'short',
        thankYouUrl: 'javascript:alert(1)',
      }),
      undefined,
      { fields: {}, shouldUseNativeValidation: false } as never,
    );
    expect(Object.keys(bad.errors).sort()).toEqual([
      'consentText',
      'name',
      'originsText',
      'thankYouUrl',
    ]);
    const good = await resolver(values(), undefined, {
      fields: {},
      shouldUseNativeValidation: false,
    } as never);
    expect(good.errors).toEqual({});
  });
});

describe('LeadFormDialog', () => {
  beforeEach(() => setAuth(['campaign:manage']));

  it('creates a form and reports it saved', async () => {
    const createLeadForm = vi.fn().mockResolvedValue(form());
    setAuth(['campaign:manage'], { createLeadForm });
    const onSaved = vi.fn();
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={null} onSaved={onSaved} />);
    await userEvent.type(screen.getByLabelText(/^Form name/), 'Landing page');
    await userEvent.type(screen.getByLabelText(/^Allowed websites/), 'https://www.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Create form' }));
    await waitFor(() => expect(createLeadForm).toHaveBeenCalled());
    const body = createLeadForm.mock.calls[0]?.[0];
    expect(body).toMatchObject({
      name: 'Landing page',
      allowedOrigins: ['https://www.example.com'],
      captchaRequired: false,
    });
    expect(body.fields.map((f: { key: string }) => f.key)).toEqual(['name', 'phone']);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('shows validation errors in the page language and does not call the API', async () => {
    const createLeadForm = vi.fn();
    setAuth(['campaign:manage'], { createLeadForm });
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={null} onSaved={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create form' }));
    expect((await screen.findAllByText('This field is required')).length).toBeGreaterThan(0);
    expect(createLeadForm).not.toHaveBeenCalled();
  });

  it('shows a translated server error, never the raw server text', async () => {
    const createLeadForm = vi
      .fn()
      .mockRejectedValue(new ApiClientError('FORBIDDEN', 'raw server text', 403));
    setAuth(['campaign:manage'], { createLeadForm });
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={null} onSaved={vi.fn()} />);
    await userEvent.type(screen.getByLabelText(/^Form name/), 'Landing page');
    await userEvent.type(screen.getByLabelText(/^Allowed websites/), 'https://www.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Create form' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('raw server text')).toBeNull();
  });

  it('edits an existing form with its values filled in; name and phone cannot be turned off', async () => {
    const updateLeadForm = vi.fn().mockResolvedValue(form({ name: 'Renamed' }));
    setAuth(['campaign:manage'], { updateLeadForm });
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={form()} onSaved={vi.fn()} />);
    const name = screen.getByLabelText(/^Form name/) as HTMLInputElement;
    expect(name.value).toBe('Landing page');
    expect((screen.getByRole('checkbox', { name: 'Name' }) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('checkbox', { name: 'Phone' }) as HTMLInputElement).disabled).toBe(
      true,
    );
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateLeadForm).toHaveBeenCalledWith(
        form().id,
        expect.objectContaining({ name: 'Renamed' }),
      ),
    );
  });

  it('saving an edit leaves the assignment rule alone for people who cannot list users', async () => {
    const updateLeadForm = vi.fn().mockResolvedValue(form());
    setAuth(['campaign:manage'], { updateLeadForm });
    const existing = form({
      assignment: { strategy: 'round_robin', agentIds: ['64b000000000000000000009'] },
    });
    renderWithIntl(
      <LeadFormDialog open onOpenChange={vi.fn()} form={existing} onSaved={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateLeadForm).toHaveBeenCalled());
    expect(updateLeadForm.mock.calls[0]?.[1]).not.toHaveProperty('assignment');
  });

  it('lets an admin give a form its own assignment rule, and requires at least one person', async () => {
    const updateLeadForm = vi.fn().mockResolvedValue(form());
    const listUsers = vi.fn().mockImplementation(({ role }: { role: string }) =>
      Promise.resolve({
        items: role === 'AGENT' ? [{ id: '64b000000000000000000009', name: 'Agent Ali' }] : [],
      }),
    );
    setAuth(['campaign:manage', 'user:read'], { updateLeadForm, listUsers });
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={form()} onSaved={vi.fn()} />);
    await userEvent.selectOptions(screen.getByLabelText('Assignment rule'), 'by_load');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Choose at least one person.')).toBeTruthy();
    expect(updateLeadForm).not.toHaveBeenCalled();

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Agent Ali' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateLeadForm).toHaveBeenCalled());
    expect(updateLeadForm.mock.calls[0]?.[1]).toMatchObject({
      assignment: { strategy: 'by_load', agentIds: ['64b000000000000000000009'] },
    });
  });

  it('shows a saved agent who is no longer active so they can be removed', async () => {
    const updateLeadForm = vi.fn().mockResolvedValue(form());
    const listUsers = vi.fn().mockResolvedValue({ items: [] });
    setAuth(['campaign:manage', 'user:read'], { updateLeadForm, listUsers });
    const existing = form({
      assignment: { strategy: 'round_robin', agentIds: ['64b000000000000000000009'] },
    });
    renderWithIntl(
      <LeadFormDialog open onOpenChange={vi.fn()} form={existing} onSaved={vi.fn()} />,
    );
    const box = await screen.findByRole('checkbox', { name: 'Inactive or unknown person' });
    expect((box as HTMLInputElement).checked).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText('Assignment rule'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateLeadForm).toHaveBeenCalled());
    expect(updateLeadForm.mock.calls[0]?.[1]).toMatchObject({ assignment: null });
  });

  it('loads the project list only for people who may read inventory', async () => {
    const listProjects = vi.fn().mockResolvedValue({ items: [{ id: 'p1', name: 'Sky Tower' }] });
    setAuth(['campaign:manage', 'inventory:read'], { listProjects });
    renderWithIntl(<LeadFormDialog open onOpenChange={vi.fn()} form={null} onSaved={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'Sky Tower' })).toBeTruthy();
  });

  it('does not run scripts or inject HTML from a form name', () => {
    setAuth(['campaign:manage']);
    const { container } = renderWithIntl(
      <LeadFormDialog open onOpenChange={vi.fn()} form={form({ name: XSS })} onSaved={vi.fn()} />,
    );
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect((screen.getByLabelText(/^Form name/) as HTMLInputElement).value).toBe(XSS);
    expect(container).toBeTruthy();
  });
});

describe('SnippetDialog', () => {
  const snippets = {
    endpoint: 'https://api.example.com/api/public/leads/lf_x',
    scriptUrl: 'https://api.example.com/api/public/forms/embed.js',
    html: '<form action="https://api.example.com/api/public/leads/lf_x" method="POST"></form>',
    embed: '<div id="recrm-form-lf_x"></div>\n<script async src="x"></script>',
  };

  it('shows the generated code as text, switches tabs and copies', async () => {
    const getLeadFormSnippets = vi.fn().mockResolvedValue(snippets);
    setAuth(['campaign:read'], { getLeadFormSnippets });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithIntl(<SnippetDialog form={form()} onOpenChange={vi.fn()} />);
    const box = (await screen.findByRole('textbox', {
      name: 'Plain HTML form',
    })) as HTMLTextAreaElement;
    expect(box.value).toBe(snippets.html);
    await userEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(writeText).toHaveBeenCalledWith(snippets.html);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Embed script' }));
    expect(
      (screen.getByRole('textbox', { name: 'Embed script' }) as HTMLTextAreaElement).value,
    ).toBe(snippets.embed);
    expect(document.querySelector('form')).toBeNull(); // the snippet is text, not live markup
    expect(screen.getByText(/https:\/\/www\.example\.com/)).toBeTruthy();
  });

  it('shows a translated error when the code cannot be loaded', async () => {
    const getLeadFormSnippets = vi
      .fn()
      .mockRejectedValue(new ApiClientError('FORBIDDEN', 'raw server text', 403));
    setAuth(['campaign:read'], { getLeadFormSnippets });
    renderWithIntl(<SnippetDialog form={form()} onOpenChange={vi.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('raw server text')).toBeNull();
  });

  it('renders nothing when no form is chosen', () => {
    setAuth([]);
    renderWithIntl(<SnippetDialog form={null} onOpenChange={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('ImportLeadsPage', () => {
  const summary = (over: Partial<LeadImportSummary> = {}): LeadImportSummary => ({
    batchId: null,
    dryRun: true,
    fileName: 'leads.csv',
    totalRows: 3,
    created: 1,
    merged: 1,
    enriched: 0,
    skipped: 0,
    invalid: 1,
    invalidPhone: 1,
    warnings: 0,
    failed: 0,
    errors: [{ row: 4, column: 'phone', code: 'INVALID_PHONE', value: XSS, severity: 'error' }],
    errorsTruncated: false,
    status: 'dry_run',
    createdAt: null,
    ...over,
  });
  const csv = 'Full Name,Mobile,Mail\nRahim,01712845679,r@x.com\nKarima,01812845672,\nBad,12,';
  const pick = (name: string, body = csv, type = 'text/csv') =>
    userEvent.upload(
      screen.getByLabelText('CSV file') as HTMLInputElement,
      new File([body], name, { type }),
      {
        applyAccept: false,
      },
    );

  beforeEach(() => download.mockClear());

  const withApi = (importLeads: unknown, template: unknown = null) => {
    const matchImportTemplate = vi.fn().mockResolvedValue({ template });
    setAuth(['lead:import', 'lead:read'], { importLeads, matchImportTemplate });
    return matchImportTemplate;
  };

  it('finds a header below a title row, lets it be changed, and maps statuses', async () => {
    const importLeads = vi.fn().mockResolvedValue(summary({ errors: [] }));
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick(
      'list.csv',
      'Lead list,,\nনাম,মোবাইল নম্বর,স্ট্যাটাস\nরহিম,01812100001,সাইট ভিজিট\nকরিম,01812100002,অজানা',
    );
    const header = (await screen.findByLabelText('Header is on row')) as HTMLSelectElement;
    expect(header.value).toBe('2');
    await userEvent.selectOptions(header, '1');
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true);
    await userEvent.selectOptions(header, '2');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    const visit = (await screen.findByLabelText('সাইট ভিজিট')) as HTMLSelectElement;
    expect(visit.value).not.toBe('');
    await userEvent.selectOptions(screen.getByLabelText('অজানা'), 'contacted');
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    await screen.findByText('What will happen');
    expect(importLeads.mock.calls[0]?.[0]).toMatchObject({
      headerRow: 2,
      statusMap: [
        { value: 'সাইট ভিজিট', stage: visit.value },
        { value: 'অজানা', stage: 'contacted' },
      ],
    });
  });

  it('recognises a UTF-16 tab-separated Meta export', async () => {
    const importLeads = vi.fn().mockResolvedValue(summary({ errors: [] }));
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    const text =
      'id\tcreated_time\tad_id\tadset_id\tcampaign_id\tform_id\tfull_name\tphone_number\tfavourite_floor?\n' +
      'l:1\t2026-12-13T01:15:00-08:00\tag:2\tas:3\tc:4\tf:5\tPerson\tp:+8801731000137\t50';
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) {
      bytes[2 + i * 2] = text.charCodeAt(i) & 0xff;
      bytes[3 + i * 2] = text.charCodeAt(i) >> 8;
    }
    await userEvent.upload(
      screen.getByLabelText('CSV file'),
      new File([bytes], 'export.csv', { type: 'text/csv' }),
    );
    expect(await screen.findByText(/Recognised as a Meta Lead Ads export/)).toBeTruthy();
    expect(screen.getByTestId('kept-columns').textContent).toContain('favourite_floor?');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(((await screen.findByLabelText(/^Source/)) as HTMLSelectElement).value).toBe(
      'meta_lead_import',
    );
  });

  it('reuses saved settings in one click and still asks for consent', async () => {
    const importLeads = vi.fn().mockResolvedValue(summary({ errors: [] }));
    const match = withApi(importLeads, {
      mapping: { name: 'full name', phone: 'mobile' },
      statusMap: [],
      source: 'partner',
      duplicates: 'skip',
      consentSource: 'manual_import',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    renderWithIntl(<ImportLeadsPage />);
    await pick('leads.csv');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Use saved settings and check' }),
    );
    await screen.findByText('What will happen');
    expect(match).toHaveBeenCalledWith(['Full Name', 'Mobile', 'Mail']);
    expect(importLeads.mock.calls[0]?.[0]).toMatchObject({
      source: 'partner',
      duplicates: 'skip',
      mapping: { name: 'Full Name', phone: 'Mobile' },
      consent: { marketing: false },
    });
    await userEvent.click(screen.getByLabelText('I confirm these people agreed to be contacted'));
    await userEvent.click(screen.getByRole('button', { name: /Import 2 leads/ }));
    await screen.findByText(/Import finished/);
    expect(importLeads.mock.calls[1]?.[0].consent.marketing).toBe(true);
    expect(screen.getByRole('link', { name: 'View leads' })).toBeTruthy();
  });

  it('walks through mapping, options, the dry run and the import', async () => {
    const importLeads = vi
      .fn()
      .mockResolvedValueOnce(summary())
      .mockResolvedValueOnce(
        summary({ dryRun: false, batchId: 'b1', status: 'completed', created: 1, merged: 1 }),
      );
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick('leads.csv');

    // columns are guessed from the header names
    expect(await screen.findByText('Match the columns')).toBeTruthy();
    expect((screen.getByLabelText(/^Name/) as HTMLSelectElement).value).toBe('Full Name');
    expect((screen.getByLabelText(/^Phone \(/) as HTMLSelectElement).value).toBe('Mobile');
    expect((screen.getByLabelText('Email') as HTMLSelectElement).value).toBe('Mail');
    await userEvent.selectOptions(screen.getByLabelText('Email'), 'Mail');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    // consent is never assumed
    expect(await screen.findByText('Consent')).toBeTruthy();
    expect(
      (screen.getByLabelText('I confirm these people agreed to be contacted') as HTMLInputElement)
        .checked,
    ).toBe(false);
    await userEvent.selectOptions(
      screen.getByLabelText('If a phone number already exists'),
      'skip',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));

    // preview comes from the server's dry run
    expect(await screen.findByText('What will happen')).toBeTruthy();
    const first = importLeads.mock.calls[0]?.[0];
    expect(first).toMatchObject({
      dryRun: true,
      duplicates: 'skip',
      source: 'import',
      autoAssign: true,
      headerRow: 1,
      mapping: expect.objectContaining({ name: 'Full Name', phone: 'Mobile', email: 'Mail' }),
    });
    expect(first.consent).toEqual({ marketing: false, whatsapp: false, source: 'manual_import' });
    const sum = within(screen.getByTestId('import-summary'));
    expect(sum.getByText('Rows').nextSibling?.textContent).toBe('3');
    // an XSS value in the error table is text, not markup
    expect(screen.getByText(XSS)).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Import 2 leads' }));
    expect(await screen.findByText(/Import finished: 1 new, 1 merged/)).toBeTruthy();
    expect(importLeads.mock.calls[1]?.[0]).toMatchObject({ dryRun: false });

    await userEvent.click(screen.getByRole('button', { name: 'Download error report' }));
    expect(download).toHaveBeenCalledWith(
      'lead-import-errors.csv',
      expect.stringContaining('INVALID_PHONE'),
    );
  });

  it('sends consent only when ticked', async () => {
    const importLeads = vi.fn().mockResolvedValue(summary({ errors: [], invalid: 0 }));
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick('leads.csv');
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await userEvent.click(
      await screen.findByLabelText('I confirm these people agreed to be contacted'),
    );
    await userEvent.selectOptions(
      screen.getByLabelText('Where was consent given?'),
      'meta_lead_form',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    await screen.findByText('What will happen');
    expect(importLeads.mock.calls[0]?.[0].consent).toEqual({
      marketing: true,
      whatsapp: false,
      source: 'meta_lead_form',
    });
  });

  it('will not continue until name and phone are mapped', async () => {
    withApi(vi.fn());
    renderWithIntl(<ImportLeadsPage />);
    await pick('x.csv', 'A,B\n1,2');
    expect(await screen.findByText(/could not find the row with the column names/)).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Header is on row'), '1');
    expect((await screen.findByRole('button', { name: 'Next' })).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.getByText('Choose a column for name and for phone to continue.')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText(/^Name/), 'A');
    await userEvent.selectOptions(screen.getByLabelText(/^Phone \(/), 'B');
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(false);
  });

  it('rejects non-CSV, empty and header-only files without calling the API', async () => {
    const importLeads = vi.fn();
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick('photo.png', 'x', 'image/png');
    expect(await screen.findByText('Please choose a .csv, .tsv or .txt file.')).toBeTruthy();
    await pick('empty.csv', '');
    expect(await screen.findByText('The file is empty.')).toBeTruthy();
    await pick('head.csv', 'Name,Phone');
    expect(await screen.findByText('The file has a header but no rows.')).toBeTruthy();
    await pick('quote.csv', 'Name,Phone\n"A,1');
    expect(await screen.findByText('The file is not a valid CSV (check the quotes).')).toBeTruthy();
    expect(importLeads).not.toHaveBeenCalled();
  });

  it('explains a server-side file problem in words, and lets the user go back', async () => {
    const importLeads = vi.fn().mockRejectedValue(
      new ApiClientError('IMPORT_FILE_INVALID', 'raw server text', 422, {
        reason: 'TOO_MANY_ROWS',
      }),
    );
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick('leads.csv');
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Check the file' }));
    expect(await screen.findByText(/too many rows/)).toBeTruthy();
    expect(screen.queryByText('raw server text')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Match the columns')).toBeTruthy();
  });

  it('does not offer to import when nothing would be created', async () => {
    const importLeads = vi
      .fn()
      .mockResolvedValue(summary({ created: 0, merged: 0, invalid: 3, errors: [] }));
    withApi(importLeads);
    renderWithIntl(<ImportLeadsPage />);
    await pick('leads.csv');
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Check the file' }));
    await screen.findByText('What will happen');
    expect(screen.getByRole('button', { name: /Import 0 leads/ }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});
