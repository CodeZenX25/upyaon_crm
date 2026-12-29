'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { REPORT_DAYS, type UnmatchedSource } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import type { SourceRef } from './rule-dialog';

export function PeriodSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (days: string) => void;
}) {
  const t = useTranslations('assignment');
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{t('period')}</Label>
      <Select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="sm:min-w-40"
      >
        {REPORT_DAYS.map((d) => (
          <option key={d} value={d}>
            {t('lastDays', { days: d })}
          </option>
        ))}
      </Select>
    </div>
  );
}

export const SourceName = ({ name, id }: { name: string | null; id: string }) => (
  <div className="max-w-64 break-words">
    {name && <span className="block font-medium">{name}</span>}
    <span className={name ? 'block text-xs text-muted-foreground' : 'font-medium'}>{id}</span>
  </div>
);

/** Ads and forms that sent leads and have no rule. Remount (new `key`) after a rule changed. */
export function UnmatchedSources({
  onCreateRule,
  onAssign,
}: {
  onCreateRule: (s: SourceRef) => void;
  onAssign: (s: SourceRef) => void;
}) {
  const t = useTranslations('assignment');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const table = useServerTable<UnmatchedSource, { days: string }>(
    (p, signal) =>
      api.listUnmatchedSources(
        { page: p.page, pageSize: p.pageSize, sort: p.sort, days: p.filters.days },
        signal,
      ),
    { filters: { days: '30' }, sort: '-leads', pageSize: 10 },
  );
  const refOf = ({ matchType, metaId, name }: UnmatchedSource): SourceRef => ({
    matchType,
    metaId,
    name,
  });

  const columns: Column<UnmatchedSource>[] = [
    { id: 'type', header: t('columns.type'), cell: (s) => t(`type.${s.matchType}`) },
    {
      id: 'source',
      header: t('columns.source'),
      cell: (s) => <SourceName name={s.name} id={s.metaId} />,
    },
    { id: 'campaign', header: t('columns.campaign'), cell: (s) => s.campaignName ?? '–' },
    {
      id: 'leads',
      header: t('columns.leads'),
      sortKey: 'leads',
      cell: (s) => format.number(s.leads),
    },
    {
      id: 'unassigned',
      header: t('columns.unassigned'),
      sortKey: 'unassigned',
      cell: (s) => format.number(s.unassigned),
    },
    {
      id: 'last',
      header: t('columns.lastLead'),
      sortKey: 'lastLeadAt',
      cell: (s) => format.dateTime(new Date(s.lastLeadAt), { dateStyle: 'medium' }),
    },
    {
      id: 'actions',
      header: tCommon('actions'),
      cell: (s) => (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            aria-label={t('unmatched.createOne', { name: s.name ?? s.metaId })}
            onClick={() => onCreateRule(refOf(s))}
          >
            {t('unmatched.create')}
          </Button>
          {s.unassigned > 0 && (
            <Button
              size="sm"
              variant="outline"
              aria-label={t('existing.openOne', { name: s.name ?? s.metaId })}
              onClick={() => onAssign(refOf(s))}
            >
              {t('existing.open')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <section aria-labelledby="unmatched-title" className="flex flex-col gap-3">
      <div>
        <h2 id="unmatched-title" className="text-lg font-semibold">
          {t('unmatched.title')}
        </h2>
        <p className="max-w-2xl text-sm text-muted-foreground">{t('unmatched.body')}</p>
      </div>
      <DataTable
        caption={t('unmatched.title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(s) => `${s.matchType}:${s.metaId}`}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{ title: t('unmatched.emptyTitle'), description: t('unmatched.emptyBody') }}
        sort={table.params.sort}
        onSortChange={table.setSort}
        page={table.params.page}
        pageSize={table.params.pageSize}
        total={table.data?.total ?? 0}
        totalPages={table.data?.totalPages ?? 0}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        toolbar={
          <PeriodSelect
            id="unmatched-days"
            value={table.params.filters.days}
            onChange={(days) => table.setFilters({ days })}
          />
        }
      />
    </section>
  );
}
