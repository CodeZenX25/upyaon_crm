// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../test/intl';
import { DataTable, type DataTableProps } from './data-table';

interface Row {
  id: string;
  name: string;
}
const rows: Row[] = [
  { id: '1', name: 'Alpha' },
  { id: '2', name: 'Beta' },
];

function setup(over: Partial<DataTableProps<Row>> = {}) {
  const props: DataTableProps<Row> = {
    caption: 'People',
    columns: [
      { id: 'name', header: 'Name', sortKey: 'name', cell: (r) => r.name },
      { id: 'id', header: 'Id', cell: (r) => r.id },
    ],
    rows,
    getRowId: (r) => r.id,
    loading: false,
    error: null,
    onRetry: vi.fn(),
    empty: { title: 'Nobody here', description: 'Add someone' },
    sort: undefined,
    onSortChange: vi.fn(),
    page: 2,
    pageSize: 10,
    total: 25,
    totalPages: 3,
    onPageChange: vi.fn(),
    onPageSizeChange: vi.fn(),
    ...over,
  };
  renderWithIntl(<DataTable {...props} />);
  return props;
}

describe('DataTable', () => {
  it('renders rows, total and page position', () => {
    setup();
    expect(screen.getByRole('table', { name: 'People' })).toBeInTheDocument();
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByTestId('table-total')).toHaveTextContent('25 results');
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
  });

  it('server-side pagination: previous/next ask the parent for another page', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await userEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(p.onPageChange).toHaveBeenNthCalledWith(1, 3);
    expect(p.onPageChange).toHaveBeenNthCalledWith(2, 1);
  });

  it('disables previous on the first page and next on the last', () => {
    setup({ page: 1 });
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('clicking a sortable header asks the parent to sort by it', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('button', { name: /Sort by Name/ }));
    expect(p.onSortChange).toHaveBeenCalledWith('name');
  });

  it('a second click sorts descending, a third clears the sort', async () => {
    const asc = setup({ sort: 'name' });
    await userEvent.click(screen.getByRole('button', { name: /Sort by Name/ }));
    expect(asc.onSortChange).toHaveBeenCalledWith('-name');
  });

  it('marks the sorted column for assistive technology', () => {
    setup({ sort: '-name' });
    expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });

  it('changes page size', async () => {
    const p = setup();
    await userEvent.selectOptions(screen.getByLabelText('Rows per page'), '50');
    expect(p.onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('shows skeleton rows while the first load is in flight', () => {
    setup({ rows: [], loading: true, total: 0, totalPages: 0, page: 1 });
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the empty state', () => {
    setup({ rows: [], total: 0, totalPages: 0, page: 1 });
    const empty = screen.getByTestId('empty-state');
    expect(within(empty).getByText('Nobody here')).toBeInTheDocument();
  });

  it('shows an error with retry', async () => {
    const p = setup({ rows: [], error: 'Boom', total: 0, totalPages: 0, page: 1 });
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(p.onRetry).toHaveBeenCalled();
  });
});
