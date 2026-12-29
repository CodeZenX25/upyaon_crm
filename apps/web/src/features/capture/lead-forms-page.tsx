'use client';

import { Code2, FileInput, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import type { LeadForm } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import { LeadFormDialog } from './lead-form-dialog';
import { SnippetDialog } from './snippet-dialog';

interface Filters {
  status: string;
}
const EMPTY: Filters = { status: '' };

export function LeadFormsPage() {
  const t = useTranslations('capture');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const manage = can('campaign:manage');

  const table = useServerTable<LeadForm, Filters>(
    (p, signal) =>
      api.listLeadForms(
        { page: p.page, pageSize: p.pageSize, sort: p.sort, status: p.filters.status },
        signal,
      ),
    { filters: EMPTY, sort: '-createdAt' },
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<LeadForm | null>(null);
  const [dialogKey, setDialogKey] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<LeadForm | null>(null);
  const [snippetTarget, setSnippetTarget] = useState<LeadForm | null>(null);
  const openForm = (form: LeadForm | null) => {
    setEditTarget(form);
    setDialogKey((k) => k + 1);
    setFormOpen(true);
  };

  async function toggle(form: LeadForm) {
    const next = form.status === 'active' ? 'paused' : 'active';
    try {
      await api.updateLeadForm(form.id, { status: next });
      toast.success(next === 'paused' ? t('toast.paused') : t('toast.resumed'));
      table.reload();
    } catch (err) {
      toast.error(toMessage(err));
    }
  }

  const columns: Column<LeadForm>[] = [
    {
      id: 'name',
      header: t('columns.name'),
      sortKey: 'name',
      cell: (f) => <span className="font-medium">{f.name}</span>,
    },
    {
      id: 'status',
      header: t('columns.status'),
      sortKey: 'status',
      cell: (f) => (
        <Badge tone={f.status === 'active' ? 'success' : 'warning'}>
          {t(`status.${f.status}`)}
        </Badge>
      ),
    },
    {
      id: 'origins',
      header: t('columns.origins'),
      cell: (f) => <span className="break-all">{f.allowedOrigins.join(', ')}</span>,
    },
    {
      id: 'submissions',
      header: t('columns.submissions'),
      sortKey: 'submissionCount',
      cell: (f) => format.number(f.submissionCount),
    },
    {
      id: 'last',
      header: t('columns.last'),
      cell: (f) =>
        f.lastSubmissionAt
          ? format.dateTime(new Date(f.lastSubmissionAt), {
              dateStyle: 'medium',
              timeStyle: 'short',
            })
          : tCommon('never'),
    },
    {
      id: 'actions',
      header: tCommon('actions'),
      className: 'lg:w-44',
      cell: (f) => (
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('row.snippet', { name: f.name })}
            onClick={() => setSnippetTarget(f)}
          >
            <Code2 aria-hidden="true" />
          </Button>
          {manage && (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('row.edit', { name: f.name })}
                onClick={() => openForm(f)}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={
                  f.status === 'active'
                    ? t('row.pause', { name: f.name })
                    : t('row.resume', { name: f.name })
                }
                onClick={() => toggle(f)}
              >
                {f.status === 'active' ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('row.delete', { name: f.name })}
                onClick={() => setDeleteTarget(f)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      ),
    },
  ];

  const filtersActive = table.params.filters.status !== '';

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground">{t('description')}</p>
        </div>
        {manage && (
          <Button onClick={() => openForm(null)}>
            <Plus aria-hidden="true" />
            {t('create')}
          </Button>
        )}
      </div>

      <DataTable
        caption={t('title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(f) => f.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{
          title: filtersActive ? t('noMatchTitle') : t('emptyTitle'),
          description: filtersActive ? t('noMatchBody') : t('emptyBody'),
          action: filtersActive ? (
            <Button variant="outline" onClick={() => table.setFilters(EMPTY)}>
              {tCommon('clearFilters')}
            </Button>
          ) : manage ? (
            <Button onClick={() => openForm(null)}>
              <FileInput aria-hidden="true" />
              {t('create')}
            </Button>
          ) : undefined,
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="filter-form-status">{t('fields.status')}</Label>
            <Select
              id="filter-form-status"
              value={table.params.filters.status}
              onChange={(e) => table.setFilters({ status: e.target.value })}
              className="sm:min-w-40"
            >
              <option value="">{tCommon('all')}</option>
              <option value="active">{t('status.active')}</option>
              <option value="paused">{t('status.paused')}</option>
            </Select>
          </div>
        }
      />

      <LeadFormDialog
        key={dialogKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        form={editTarget}
        onSaved={(saved) => {
          table.reload();
          if (!editTarget) setSnippetTarget(saved);
        }}
      />
      <SnippetDialog form={snippetTarget} onOpenChange={(o) => !o && setSnippetTarget(null)} />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={t('deleteTitle')}
        description={deleteTarget ? t('deleteBody', { name: deleteTarget.name }) : ''}
        confirmLabel={t('deleteConfirm')}
        destructive
        onConfirm={async () => {
          if (!deleteTarget) return;
          await api.deleteLeadForm(deleteTarget.id);
          toast.success(t('toast.deleted'));
          table.reload();
        }}
      />
    </div>
  );
}
