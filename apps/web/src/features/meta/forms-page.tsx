'use client';

import { ArrowLeft } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import type { MetaForm } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { useErrorMessage } from '../../lib/use-error-message';
import { MetaFormDialog } from './form-dialog';

export function MetaFormsPage() {
  const t = useTranslations('meta.forms');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const [editing, setEditing] = useState<MetaForm | null>(null);
  const table = useServerTable<MetaForm, Record<string, never>>(
    (p, signal) => api.listMetaForms({ page: p.page, pageSize: p.pageSize, sort: p.sort }, signal),
    { filters: {}, sort: '-updatedAt' },
  );
  const nameOf = (f: MetaForm) => f.name ?? f.formId;

  const columns: Column<MetaForm>[] = [
    {
      id: 'name',
      header: t('name'),
      sortKey: 'name',
      cell: (f) => <span className="font-medium">{nameOf(f)}</span>,
    },
    {
      id: 'state',
      header: t('state'),
      cell: (f) => (
        <Badge tone={f.reviewed ? 'success' : 'warning'}>
          {f.reviewed ? t('reviewed') : t('guessed')}
        </Badge>
      ),
    },
    { id: 'questions', header: t('questions'), cell: (f) => format.number(f.questions.length) },
    {
      id: 'updated',
      header: t('updated'),
      sortKey: 'updatedAt',
      cell: (f) => format.dateTime(new Date(f.updatedAt), { dateStyle: 'medium' }),
    },
  ];
  if (can('campaign:manage'))
    columns.push({
      id: 'actions',
      header: tCommon('actions'),
      cell: (f) => (
        <Button
          size="sm"
          variant="outline"
          aria-label={t('editOne', { name: nameOf(f) })}
          onClick={() => setEditing(f)}
        >
          {t('edit')}
        </Button>
      ),
    });

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <Link
          href="/integrations/meta"
          className="mb-2 inline-flex items-center gap-1 text-sm underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('description')}</p>
      </div>
      <DataTable
        caption={t('title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(f) => f.id}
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
      {editing && (
        <MetaFormDialog
          key={editing.id}
          form={editing}
          onClose={() => setEditing(null)}
          onSaved={table.reload}
        />
      )}
    </div>
  );
}
