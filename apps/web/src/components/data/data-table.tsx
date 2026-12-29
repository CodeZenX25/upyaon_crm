'use client';

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { EmptyState, ErrorState } from '../states';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Skeleton } from '../ui/skeleton';

export interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** API sort field. Omit for a column that cannot be sorted. */
  sortKey?: string;
  className?: string;
}

export interface DataTableProps<T> {
  /** Accessible name of the table. */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  getRowId: (row: T) => string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  empty: { title: string; description?: string; action?: ReactNode };
  sort: string | undefined;
  onSortChange: (sort: string | undefined) => void;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  pageSizeOptions?: number[];
  /** Filters / actions rendered above the table. */
  toolbar?: ReactNode;
}

const nextSort = (current: string | undefined, key: string): string | undefined =>
  current === key ? `-${key}` : current === `-${key}` ? undefined : key;

/**
 * Below `lg` every row is shown as a card: the cells stack and each one carries its column header as
 * a label. The explicit roles keep the table semantics, which browsers may drop with `display`.
 */
export function DataTable<T>(props: DataTableProps<T>) {
  const t = useTranslations('table');
  const {
    caption,
    columns,
    rows,
    getRowId,
    loading,
    error,
    onRetry,
    empty,
    sort,
    onSortChange,
    page,
    pageSize,
    total,
    totalPages,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions = [10, 20, 50],
    toolbar,
  } = props;

  const sortId = useId();
  const sortable = columns.filter((c) => c.sortKey);
  const showSkeleton = loading && rows.length === 0 && !error;

  return (
    <div className="flex flex-col gap-3">
      {toolbar && (
        <div className="grid grid-cols-2 items-end gap-3 *:min-w-0 sm:flex sm:flex-wrap [&>form]:col-span-2">
          {toolbar}
        </div>
      )}

      {/* The column headers (and their sort buttons) are hidden on small screens. */}
      {sortable.length > 0 && rows.length > 0 && (
        <div className="flex items-center gap-2 lg:hidden">
          <Label htmlFor={sortId} className="shrink-0">
            {t('sort')}
          </Label>
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <Select
              id={sortId}
              value={sort ?? ''}
              onChange={(e) => onSortChange(e.target.value || undefined)}
            >
              <option value="">{t('sortDefault')}</option>
              {sortable.flatMap((c) => [
                <option key={c.id} value={c.sortKey}>
                  {t('sortAscOption', { column: c.header })}
                </option>,
                <option key={`-${c.id}`} value={`-${c.sortKey}`}>
                  {t('sortDescOption', { column: c.header })}
                </option>,
              ])}
            </Select>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-lg border bg-card">
        {error && rows.length === 0 ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : !loading && rows.length === 0 ? (
          <EmptyState title={empty.title} description={empty.description} action={empty.action} />
        ) : (
          <div className="overflow-x-auto" role="region" aria-label={caption} tabIndex={0}>
            <table
              role="table"
              className={cn(
                'block w-full text-start text-sm lg:table lg:min-w-[40rem]',
                loading && 'opacity-60',
              )}
              aria-busy={loading}
            >
              <caption className="sr-only">{caption}</caption>
              <thead
                role="rowgroup"
                className="hidden border-b bg-muted text-start lg:table-header-group"
              >
                <tr role="row">
                  {columns.map((col) => {
                    const active =
                      col.sortKey && (sort === col.sortKey || sort === `-${col.sortKey}`);
                    const dir =
                      sort === col.sortKey
                        ? 'ascending'
                        : sort === `-${col.sortKey}`
                          ? 'descending'
                          : 'none';
                    return (
                      <th
                        key={col.id}
                        role="columnheader"
                        scope="col"
                        aria-sort={col.sortKey ? dir : undefined}
                        className={cn('px-4 py-3 text-start font-medium', col.className)}
                      >
                        {col.sortKey ? (
                          <button
                            type="button"
                            onClick={() => onSortChange(nextSort(sort, col.sortKey as string))}
                            aria-label={`${t('sortBy', { column: col.header })}${
                              dir === 'none'
                                ? ''
                                : `, ${dir === 'ascending' ? t('sortedAsc') : t('sortedDesc')}`
                            }`}
                            className="-mx-2 inline-flex min-h-9 items-center gap-1 rounded-md px-2 hover:bg-card"
                          >
                            {col.header}
                            {!active ? (
                              <ArrowUpDown
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                            ) : dir === 'ascending' ? (
                              <ArrowUp aria-hidden="true" className="size-3.5" />
                            ) : (
                              <ArrowDown aria-hidden="true" className="size-3.5" />
                            )}
                          </button>
                        ) : (
                          col.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody role="rowgroup" className="block divide-y lg:table-row-group">
                {showSkeleton
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} role="row" className="block py-2 lg:table-row lg:py-0">
                        {columns.map((c) => (
                          <td
                            key={c.id}
                            role="cell"
                            className="block px-4 py-1.5 lg:table-cell lg:py-3"
                          >
                            <Skeleton className="h-5 w-full" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((row) => (
                      <tr
                        key={getRowId(row)}
                        role="row"
                        className="block py-2 hover:bg-muted/50 lg:table-row lg:py-0"
                      >
                        {columns.map((col, i) => (
                          <td
                            key={col.id}
                            role="cell"
                            data-label={col.header}
                            className={cn(
                              'px-4 py-1.5 align-middle lg:table-cell lg:py-3',
                              // The first column is the card's title; buttons need the full width.
                              i === 0
                                ? 'block text-base lg:text-sm'
                                : col.id === 'actions'
                                  ? 'block'
                                  : 'grid grid-cols-[35%_minmax(0,1fr)] gap-3 before:text-muted-foreground before:content-[attr(data-label)] lg:before:content-none',
                              col.className,
                            )}
                          >
                            <div className="min-w-0 break-words">{col.cell(row)}</div>
                          </td>
                        ))}
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm">
          <p aria-live="polite" data-testid="table-total">
            {t('total', { count: total })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">{t('rowsPerPage')}</span>
              <Select
                value={pageSize}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
                className="min-h-9 w-20"
              >
                {pageSizeOptions.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </label>
            <span>{t('pageOf', { page, total: Math.max(totalPages, 1) })}</span>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="icon"
                aria-label={t('previous')}
                disabled={page <= 1 || loading}
                onClick={() => onPageChange(page - 1)}
              >
                <ChevronLeft aria-hidden="true" className="rtl:rotate-180" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label={t('next')}
                disabled={page >= totalPages || loading}
                onClick={() => onPageChange(page + 1)}
              >
                <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
