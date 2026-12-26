'use client';

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { EmptyState, ErrorState } from '../states';
import { Button } from '../ui/button';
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

  const showSkeleton = loading && rows.length === 0 && !error;

  return (
    <div className="flex flex-col gap-3">
      {toolbar && <div className="flex flex-wrap items-end gap-3">{toolbar}</div>}

      <div className="overflow-hidden rounded-lg border bg-card">
        {error && rows.length === 0 ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : !loading && rows.length === 0 ? (
          <EmptyState title={empty.title} description={empty.description} action={empty.action} />
        ) : (
          <div className="overflow-x-auto" role="region" aria-label={caption} tabIndex={0}>
            <table
              className={cn('w-full min-w-[40rem] text-start text-sm', loading && 'opacity-60')}
              aria-busy={loading}
            >
              <caption className="sr-only">{caption}</caption>
              <thead className="border-b bg-muted text-start">
                <tr>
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
              <tbody className="divide-y">
                {showSkeleton
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i}>
                        {columns.map((c) => (
                          <td key={c.id} className="px-4 py-3">
                            <Skeleton className="h-5 w-full" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((row) => (
                      <tr key={getRowId(row)} className="hover:bg-muted/50">
                        {columns.map((col) => (
                          <td key={col.id} className={cn('px-4 py-3 align-middle', col.className)}>
                            {col.cell(row)}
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
