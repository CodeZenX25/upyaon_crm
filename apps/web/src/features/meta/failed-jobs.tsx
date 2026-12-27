'use client';

import { RotateCw } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import type { MetaFailedJob } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Button } from '../../components/ui/button';
import { useErrorMessage } from '../../lib/use-error-message';

/** Leads that could not be imported (dead letters), with a retry for administrators. */
export function FailedJobs({ onRetried }: { onRetried: () => void }) {
  const t = useTranslations('meta');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const admin = can('settings:manage');
  const [busy, setBusy] = useState(false);
  const table = useServerTable<MetaFailedJob, Record<string, never>>(
    (p, signal) =>
      api.listMetaFailedJobs({ page: p.page, pageSize: p.pageSize, sort: p.sort }, signal),
    { filters: {}, sort: '-updatedAt' },
  );

  async function retry(id?: string) {
    setBusy(true);
    try {
      const { retried } = await api.retryMetaJobs(id);
      toast.success(t('toast.retried', { count: retried }));
    } catch (err) {
      toast.error(toMessage(err));
    } finally {
      setBusy(false);
      table.reload();
      onRetried();
    }
  }

  const columns: Column<MetaFailedJob>[] = [
    { id: 'lead', header: t('jobs.lead'), cell: (j) => j.leadgenId },
    { id: 'reason', header: t('jobs.reason'), cell: (j) => t(`jobError.${j.error}`) },
    { id: 'attempts', header: t('jobs.attempts'), cell: (j) => format.number(j.attempts) },
    {
      id: 'at',
      header: t('jobs.at'),
      sortKey: 'updatedAt',
      cell: (j) =>
        format.dateTime(new Date(j.failedAt), { dateStyle: 'medium', timeStyle: 'short' }),
    },
  ];
  if (admin)
    columns.push({
      id: 'actions',
      header: tCommon('actions'),
      cell: (j) => (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-label={t('jobs.retryOne', { id: j.leadgenId })}
          onClick={() => retry(j.id)}
        >
          {t('jobs.retry')}
        </Button>
      ),
    });

  const total = table.data?.total ?? 0;
  return (
    <section aria-labelledby="meta-failed-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="meta-failed-title" className="text-lg font-semibold">
            {t('jobs.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('jobs.body')}</p>
        </div>
        {admin && total > 0 && (
          <Button variant="outline" disabled={busy} onClick={() => retry()}>
            <RotateCw aria-hidden="true" />
            {t('jobs.retryAll')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('jobs.title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(j) => j.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{ title: t('jobs.emptyTitle'), description: t('jobs.emptyBody') }}
        sort={table.params.sort}
        onSortChange={table.setSort}
        page={table.params.page}
        pageSize={table.params.pageSize}
        total={total}
        totalPages={table.data?.totalPages ?? 0}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
      />
    </section>
  );
}
