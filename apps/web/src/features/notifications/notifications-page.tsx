'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import type { Notification } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { useErrorMessage } from '../../lib/use-error-message';
import { NOTIFICATIONS_CHANGED } from './bell';

export function NotificationsPage() {
  const t = useTranslations('notifications');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [pending, setPending] = useState(false);
  const table = useServerTable<Notification, Record<string, never>>(
    (p, signal) =>
      api.listNotifications({ page: p.page, pageSize: p.pageSize, sort: p.sort }, signal),
    { filters: {}, sort: '-createdAt' },
  );
  const rows = table.data?.items ?? [];

  async function markRead(ids?: string[]) {
    setPending(true);
    try {
      await api.markNotificationsRead(ids);
      table.reload();
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
    } catch (err) {
      toast.error(toMessage(err));
    } finally {
      setPending(false);
    }
  }

  const text = (n: Notification) =>
    n.type === 'lead.assigned'
      ? t('assigned', { count: n.count })
      : t(`fallback.${n.fallback ?? 'UNASSIGNED'}`, {
          count: n.count,
          agent: n.agentName ?? t('someone'),
        });

  const columns: Column<Notification>[] = [
    {
      id: 'what',
      header: t('what'),
      cell: (n) => (
        <div className="flex flex-col items-start gap-1">
          <span className={n.read ? undefined : 'font-semibold'}>{text(n)}</span>
          {n.leadId && n.leadName && (
            <Link
              href={`/leads/${n.leadId}`}
              className="underline"
              onClick={() => !n.read && void markRead([n.id])}
            >
              {n.leadName}
            </Link>
          )}
          {n.sourceName && (
            <span className="text-xs text-muted-foreground">
              {t('from', { source: n.sourceName })}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'when',
      header: t('when'),
      sortKey: 'createdAt',
      cell: (n) =>
        format.dateTime(new Date(n.createdAt), { dateStyle: 'medium', timeStyle: 'short' }),
    },
    {
      id: 'state',
      header: t('state'),
      cell: (n) => (n.read ? t('read') : <Badge tone="info">{t('unread')}</Badge>),
    },
  ];

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <Button
          variant="outline"
          disabled={pending || !rows.some((n) => !n.read)}
          onClick={() => void markRead()}
        >
          {t('markAll')}
        </Button>
      </div>
      <DataTable
        caption={t('title')}
        columns={columns}
        rows={rows}
        getRowId={(n) => n.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{ title: t('emptyTitle'), description: t('emptyBody') }}
        sort={table.params.sort}
        onSortChange={table.setSort}
        page={table.params.page}
        pageSize={table.params.pageSize}
        total={table.data?.total ?? 0}
        totalPages={table.data?.totalPages ?? 0}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
      />
    </div>
  );
}
