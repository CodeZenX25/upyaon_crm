// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Permission, Unit } from '@re-crm/shared';
import { renderWithIntl } from '../../test/intl';
import { ApiClientError } from '../../lib/api/client';

const auth = vi.hoisted(() => ({
  value: {} as { api: Record<string, unknown>; can: (p: string) => boolean; user: { id: string } },
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => auth.value }));

import { ImportWizard } from './import-wizard';
import { GridPagination, StatusFilter, UnitGrid } from './inventory-grid';
import { UnitDrawer } from './unit-drawer';

const unit = (over: Partial<Unit> = {}): Unit =>
  ({
    id: '64b000000000000000000001',
    projectId: '64b000000000000000000002',
    blockId: null,
    unitNo: 'A-101',
    unitType: 'APARTMENT',
    floor: 3,
    sizeSqft: 1200,
    bedrooms: 3,
    facing: 'N',
    price: 9_000_000,
    status: 'AVAILABLE',
    holdUntil: null,
    holdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as Unit;

function setAuth(perms: Permission[], api: Record<string, unknown> = {}, userId = 'u1') {
  auth.value = { api, can: (p) => perms.includes(p as Permission), user: { id: userId } };
}

describe('UnitDrawer permissions', () => {
  beforeEach(() => setAuth([]));
  const open = (u: Unit) =>
    renderWithIntl(
      <UnitDrawer
        unit={u}
        blocks={[]}
        open
        onOpenChange={vi.fn()}
        onChanged={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

  it('read-only users see details but no actions', () => {
    setAuth(['inventory:read']);
    open(unit());
    expect(screen.getByText('A-101', { exact: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hold unit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete unit' })).toBeNull();
  });

  it('sales users can hold an available unit', async () => {
    const holdUnit = vi.fn().mockResolvedValue(unit({ status: 'HELD' }));
    setAuth(['inventory:read', 'inventory:hold'], { holdUnit });
    open(unit());
    await userEvent.click(screen.getByRole('button', { name: 'Hold unit' }));
    await waitFor(() => expect(holdUnit).toHaveBeenCalledWith(unit().id, { minutes: 60 }));
  });

  it('shows a translated message when the unit was taken first', async () => {
    const holdUnit = vi
      .fn()
      .mockRejectedValue(new ApiClientError('UNIT_NOT_AVAILABLE', 'raw server text', 409));
    setAuth(['inventory:read', 'inventory:hold'], { holdUnit });
    open(unit());
    await userEvent.click(screen.getByRole('button', { name: 'Hold unit' }));
    expect(await screen.findByText(/no longer available/i)).toBeTruthy();
    expect(screen.queryByText('raw server text')).toBeNull();
  });

  it('sold units offer no status change', () => {
    setAuth(['inventory:read', 'inventory:manage']);
    open(unit({ status: 'SOLD' }));
    expect(screen.getByText(/final and cannot be changed/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark available' })).toBeNull();
  });
});

describe('UnitGrid', () => {
  it('renders units, loading, empty and error states', async () => {
    const onSelect = vi.fn();
    const base = { loading: false, error: null, onRetry: vi.fn(), filtered: false, onSelect };
    const first = renderWithIntl(<UnitGrid {...base} units={[unit()]} />);
    await userEvent.click(screen.getByRole('button', { name: /A-101/ }));
    expect(onSelect).toHaveBeenCalledOnce();
    first.unmount();
    const second = renderWithIntl(<UnitGrid {...base} units={[]} />);
    expect(screen.getByText('No units yet')).toBeTruthy();
    second.unmount();
    renderWithIntl(<UnitGrid {...base} units={[]} filtered />);
    expect(screen.getByText('No matching units')).toBeTruthy();
  });

  it('status filter reports the chosen status', async () => {
    const onChange = vi.fn();
    renderWithIntl(
      <StatusFilter
        value=""
        counts={{ AVAILABLE: 2, HELD: 0, BOOKED: 1, SOLD: 1 }}
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Sold/ }));
    expect(onChange).toHaveBeenCalledWith('SOLD');
  });

  it('pagination disables edges', () => {
    renderWithIntl(
      <GridPagination page={1} totalPages={2} total={70} loading={false} onPageChange={vi.fn()} />,
    );
    expect(
      (screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe('ImportWizard', () => {
  const dry = {
    dryRun: true,
    totalRows: 3,
    validRows: 2,
    invalidRows: 1,
    created: 0,
    errors: [{ row: 3, column: 'price', code: 'INVALID_NUMBER', value: 'x' }],
    errorsTruncated: false,
    ignoredColumns: [],
  };
  const file = (name: string, body = 'unitNo\nA-1', type = 'text/csv') =>
    new File([body], name, { type });
  const pick = async (f: File) =>
    userEvent.upload(screen.getByLabelText('CSV file') as HTMLInputElement, f, {
      applyAccept: false,
    });

  it('previews errors from a dry run, then imports the valid rows', async () => {
    const importUnits = vi
      .fn()
      .mockResolvedValueOnce(dry)
      .mockResolvedValueOnce({ ...dry, dryRun: false, created: 2 });
    setAuth([], { importUnits });
    const onImported = vi.fn();
    renderWithIntl(
      <ImportWizard open onOpenChange={vi.fn()} projectId="p1" onImported={onImported} />,
    );
    await pick(file('units.csv'));
    expect(await screen.findByText('Not a valid number.')).toBeTruthy();
    expect(importUnits).toHaveBeenNthCalledWith(1, 'p1', 'unitNo\nA-1', true);
    await userEvent.click(screen.getByRole('button', { name: /Import 2 valid units/ }));
    expect(await screen.findByText(/2 units imported/)).toBeTruthy();
    expect(importUnits).toHaveBeenNthCalledWith(2, 'p1', 'unitNo\nA-1', false);
  });

  it('rejects non-CSV and empty files without calling the API', async () => {
    const importUnits = vi.fn();
    setAuth([], { importUnits });
    renderWithIntl(
      <ImportWizard open onOpenChange={vi.fn()} projectId="p1" onImported={vi.fn()} />,
    );
    await pick(file('notes.txt', 'x', 'text/plain'));
    expect(await screen.findByText('Please choose a .csv file.')).toBeTruthy();
    await pick(file('empty.csv', ''));
    expect(await screen.findByText('The file is empty.')).toBeTruthy();
    expect(importUnits).not.toHaveBeenCalled();
  });

  it('explains a file-level rejection from the server', async () => {
    const err = new ApiClientError('IMPORT_FILE_INVALID', 'x', 422, {
      reason: 'MISSING_COLUMNS',
      columns: ['price'],
    });
    setAuth([], { importUnits: vi.fn().mockRejectedValue(err) });
    renderWithIntl(
      <ImportWizard open onOpenChange={vi.fn()} projectId="p1" onImported={vi.fn()} />,
    );
    await pick(file('units.csv'));
    expect(await screen.findByText('Required columns are missing: price.')).toBeTruthy();
  });
});
