'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  UNIT_STATUSES,
  totalOf,
  type StatusCounts,
  type Unit,
  type UnitStatus,
} from '@re-crm/shared';
import { EmptyState, ErrorState } from '../../components/states';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { cn } from '../../lib/utils';
import { UNIT_STATUS_STRIPE, UnitStatusBadge } from './status';
import { useMoney } from './use-money';

/** "All" plus one toggle per status, each with its count. A filter, so it is a set of toggle buttons. */
export function StatusFilter({
  value,
  counts,
  onChange,
}: {
  value: UnitStatus | '';
  counts: StatusCounts | null;
  onChange: (status: UnitStatus | '') => void;
}) {
  const t = useTranslations('inventory');
  const format = useFormatter();
  const items: Array<{ key: UnitStatus | ''; label: string; count: number | null }> = [
    { key: '', label: t('filters.all'), count: counts ? totalOf(counts) : null },
    ...UNIT_STATUSES.map((s) => ({
      key: s,
      label: t(`unitStatus.${s}`),
      count: counts ? counts[s] : null,
    })),
  ];
  return (
    <div role="group" aria-label={t('filters.statusGroup')} className="flex flex-wrap gap-2">
      {items.map((item) => (
        <Button
          key={item.key || 'all'}
          variant={value === item.key ? 'primary' : 'outline'}
          size="sm"
          aria-pressed={value === item.key}
          onClick={() => onChange(item.key)}
        >
          {item.label}
          {item.count !== null && (
            <span className="ms-1 rounded-full bg-background/20 px-1.5 text-xs">
              {format.number(item.count)}
            </span>
          )}
        </Button>
      ))}
    </div>
  );
}

export function UnitGrid({
  units,
  loading,
  error,
  onRetry,
  onSelect,
  selectedId,
  emptyAction,
  filtered,
}: {
  units: Unit[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelect: (unit: Unit) => void;
  selectedId?: string | null;
  emptyAction?: ReactNode;
  /** True when filters are on: the empty state then says "no matches" instead of "no units yet". */
  filtered: boolean;
}) {
  const t = useTranslations('inventory');
  const format = useFormatter();
  const money = useMoney();

  if (error && units.length === 0) return <ErrorState message={error} onRetry={onRetry} />;
  if (loading && units.length === 0)
    return (
      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
        role="status"
        aria-label={t('grid.loading')}
      >
        {Array.from({ length: 10 }, (_, i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    );
  if (units.length === 0)
    return (
      <div className="rounded-lg border bg-card">
        <EmptyState
          title={filtered ? t('grid.noMatchTitle') : t('grid.emptyTitle')}
          description={filtered ? t('grid.noMatchBody') : t('grid.emptyBody')}
          action={emptyAction}
        />
      </div>
    );

  return (
    <ul
      className={cn(
        'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
        loading && 'opacity-60',
      )}
      aria-busy={loading}
      aria-label={t('grid.label')}
    >
      {units.map((u) => (
        <li key={u.id}>
          <button
            type="button"
            onClick={() => onSelect(u)}
            aria-haspopup="dialog"
            className={cn(
              'flex min-h-28 w-full flex-col items-start gap-1 rounded-lg border border-s-4 bg-card p-3 text-start shadow-sm transition-colors hover:bg-muted',
              UNIT_STATUS_STRIPE[u.status],
              selectedId === u.id && 'ring-2 ring-ring',
            )}
          >
            <span className="text-base font-semibold">{u.unitNo}</span>
            <span className="text-xs text-muted-foreground">
              {t('grid.floorSize', {
                floor: format.number(u.floor),
                size: format.number(u.sizeSqft),
              })}
            </span>
            <span className="text-sm">{money(u.price)}</span>
            <UnitStatusBadge status={u.status} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function GridPagination({
  page,
  totalPages,
  total,
  loading,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  loading: boolean;
  onPageChange: (page: number) => void;
}) {
  const t = useTranslations('table');
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p aria-live="polite" data-testid="grid-total">
        {t('total', { count: total })}
      </p>
      <div className="flex items-center gap-3">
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
  );
}
