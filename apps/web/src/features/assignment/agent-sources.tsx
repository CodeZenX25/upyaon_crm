'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { SOURCE_MATCH_TYPES, type AgentSourceRow, type SourceMatchType } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import { PeriodSelect, SourceName } from './unmatched-sources';

/** Dashboard: what each agent made of the leads of each ad. Only for people with reports. */
export function AgentSources() {
  const { can } = useAuth();
  return can('report:read') ? <Breakdown /> : null;
}

function Breakdown() {
  const t = useTranslations('assignment');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const table = useServerTable<AgentSourceRow, { days: string; by: SourceMatchType }>(
    (p, signal) =>
      api.agentSourceReport(
        { page: p.page, pageSize: p.pageSize, sort: p.sort, ...p.filters },
        signal,
      ),
    { filters: { days: '30', by: 'AD' }, sort: '-leads', pageSize: 10 },
  );
  const { filters } = table.params;
  const number = (key: 'leads' | 'qualified' | 'siteVisits'): Column<AgentSourceRow> => ({
    id: key,
    header: t(`columns.${key}`),
    sortKey: key,
    cell: (r) => format.number(r[key]),
  });
  const columns: Column<AgentSourceRow>[] = [
    {
      id: 'agent',
      header: t('columns.agent'),
      cell: (r) => r.agentName ?? <em>{t('breakdown.nobody')}</em>,
    },
    {
      id: 'source',
      header: t(`type.${filters.by}`),
      cell: (r) => <SourceName name={r.sourceName} id={r.sourceId} />,
    },
    number('leads'),
    number('qualified'),
    number('siteVisits'),
  ];

  return (
    <section aria-labelledby="breakdown-title" className="flex flex-col gap-3">
      <div>
        <h2 id="breakdown-title" className="text-lg font-semibold">
          {t('breakdown.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('breakdown.body')}</p>
      </div>
      <DataTable
        caption={t('breakdown.title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(r) => `${r.agentId}:${r.sourceId}`}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{ title: t('breakdown.emptyTitle'), description: t('breakdown.emptyBody') }}
        sort={table.params.sort}
        onSortChange={table.setSort}
        page={table.params.page}
        pageSize={table.params.pageSize}
        total={table.data?.total ?? 0}
        totalPages={table.data?.totalPages ?? 0}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        toolbar={
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="breakdown-by">{t('breakdown.by')}</Label>
              <Select
                id="breakdown-by"
                className="sm:min-w-40"
                value={filters.by}
                onChange={(e) =>
                  table.setFilters({ ...filters, by: e.target.value as SourceMatchType })
                }
              >
                {SOURCE_MATCH_TYPES.map((m) => (
                  <option key={m} value={m}>
                    {t(`type.${m}`)}
                  </option>
                ))}
              </Select>
            </div>
            <PeriodSelect
              id="breakdown-days"
              value={filters.days}
              onChange={(days) => table.setFilters({ ...filters, days })}
            />
          </>
        }
      />
    </section>
  );
}
