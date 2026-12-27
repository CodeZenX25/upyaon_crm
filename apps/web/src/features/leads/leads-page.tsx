'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import type { Lead } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { useErrorMessage } from '../../lib/use-error-message';

interface Filters {
  search: string;
}

export function LeadsPage() {
  const t = useTranslations('leads');
  const tSource = useTranslations('capture.sources');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [search, setSearch] = useState('');
  const table = useServerTable<Lead, Filters>(
    (p, signal) =>
      api.listLeads(
        { page: p.page, pageSize: p.pageSize, sort: p.sort, search: p.filters.search },
        signal,
      ),
    { filters: { search: '' }, sort: '-createdAt' },
  );

  const columns: Column<Lead>[] = [
    {
      id: 'name',
      header: t('name'),
      sortKey: 'name',
      cell: (l) => (
        <Link href={`/leads/${l.id}`} className="font-medium underline">
          {l.name}
        </Link>
      ),
    },
    { id: 'phone', header: t('phone'), cell: (l) => l.primaryPhone },
    { id: 'source', header: t('source'), cell: (l) => tSource(l.source) },
    { id: 'stage', header: t('stageLabel'), cell: (l) => t(`stage.${l.stage}`) },
    {
      id: 'created',
      header: t('created'),
      sortKey: 'createdAt',
      cell: (l) => format.dateTime(new Date(l.createdAt), { dateStyle: 'medium' }),
    },
  ];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    table.setFilters({ search: search.trim() });
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <DataTable
        caption={t('title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(l) => l.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{
          title: table.params.filters.search ? t('noMatch') : t('empty'),
        }}
        sort={table.params.sort}
        onSortChange={table.setSort}
        page={table.params.page}
        pageSize={table.params.pageSize}
        total={table.data?.total ?? 0}
        totalPages={table.data?.totalPages ?? 0}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        toolbar={
          <form onSubmit={submit} className="flex items-end gap-2" role="search">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lead-search">{t('search')}</Label>
              <Input
                id="lead-search"
                value={search}
                maxLength={100}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button type="submit" variant="outline">
              {tCommon('search')}
            </Button>
          </form>
        }
      />
    </div>
  );
}
