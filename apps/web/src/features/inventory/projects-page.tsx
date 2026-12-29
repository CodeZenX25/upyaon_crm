'use client';

import { Building2, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { PROJECT_STATUSES, PROJECT_TYPES, type InventoryStats, type Project } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import { ProjectFormDialog } from './project-form-dialog';

interface Filters {
  status: string;
  type: string;
}
const EMPTY: Filters = { status: '', type: '' };
const STATUS_TONE = {
  UPCOMING: 'info',
  ONGOING: 'success',
  COMPLETED: 'neutral',
  ON_HOLD: 'warning',
} as const;

export function ProjectsPage() {
  const t = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const manage = can('inventory:manage');

  const table = useServerTable<Project, Filters>(
    (p, signal) =>
      api.listProjects(
        {
          page: p.page,
          pageSize: p.pageSize,
          sort: p.sort,
          status: p.filters.status,
          type: p.filters.type,
        },
        signal,
      ),
    { filters: EMPTY, sort: '-createdAt' },
  );

  // Unit counts per project, from the stats endpoint. The table works without them if this fails.
  const [stats, setStats] = useState<InventoryStats | null>(null);
  const reloadTable = table.reload;
  const [statsNonce, setStatsNonce] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api
      .inventoryStats(undefined, controller.signal)
      .then((s) => !controller.signal.aborted && setStats(s))
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, statsNonce]);
  const byProject = useMemo(
    () => new Map((stats?.projects ?? []).map((p) => [p.projectId, p])),
    [stats],
  );
  const refresh = () => {
    reloadTable();
    setStatsNonce((n) => n + 1);
  };

  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Project | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const openForm = (project: Project | null) => {
    setEditTarget(project);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  };

  const columns: Column<Project>[] = [
    {
      id: 'name',
      header: t('columns.name'),
      sortKey: 'name',
      cell: (p) => (
        <Link
          href={`/projects/${p.id}`}
          className="font-medium text-primary underline-offset-4 hover:underline"
        >
          {p.name}
        </Link>
      ),
    },
    {
      id: 'location',
      header: t('columns.location'),
      cell: (p) => [p.location.area, p.location.city].filter(Boolean).join(', '),
    },
    { id: 'type', header: t('columns.type'), cell: (p) => t(`projectType.${p.type}`) },
    {
      id: 'status',
      header: t('columns.status'),
      sortKey: 'status',
      cell: (p) => <Badge tone={STATUS_TONE[p.status]}>{t(`projectStatus.${p.status}`)}</Badge>,
    },
    {
      id: 'launch',
      header: t('columns.launch'),
      sortKey: 'launchDate',
      cell: (p) =>
        p.launchDate
          ? format.dateTime(new Date(p.launchDate), { dateStyle: 'medium', timeZone: 'UTC' })
          : tCommon('never'),
    },
    {
      id: 'units',
      header: t('columns.units'),
      cell: (p) => {
        const s = byProject.get(p.id);
        if (!s) return tCommon('none');
        const value = t('columns.unitsValue', {
          available: format.number(s.counts.AVAILABLE),
          total: format.number(s.total),
        });
        return p.totalUnits
          ? `${value} · ${t('columns.planned', { count: format.number(p.totalUnits) })}`
          : value;
      },
    },
    {
      id: 'soldOut',
      header: t('columns.soldOut'),
      cell: (p) => {
        const s = byProject.get(p.id);
        return s
          ? t('columns.percent', {
              value: format.number(s.soldOutPercent / 100, {
                style: 'percent',
                maximumFractionDigits: 1,
              }),
            })
          : tCommon('none');
      },
    },
  ];
  if (manage)
    columns.push({
      id: 'actions',
      header: tCommon('actions'),
      className: 'lg:w-28',
      cell: (p) => (
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('row.edit', { name: p.name })}
            onClick={() => openForm(p)}
          >
            <Pencil aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('row.delete', { name: p.name })}
            onClick={() => setDeleteTarget(p)}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      ),
    });

  const filtersActive = table.params.filters.status !== '' || table.params.filters.type !== '';

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('projects.title')}</h1>
          <p className="text-muted-foreground">{t('projects.description')}</p>
        </div>
        {manage && (
          <Button onClick={() => openForm(null)}>
            <Plus aria-hidden="true" />
            {t('projects.create')}
          </Button>
        )}
      </div>

      <DataTable
        caption={t('projects.title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(p) => p.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{
          title: filtersActive ? t('projects.noMatchTitle') : t('projects.emptyTitle'),
          description: filtersActive ? t('projects.noMatchBody') : t('projects.emptyBody'),
          action: filtersActive ? (
            <Button variant="outline" onClick={() => table.setFilters(EMPTY)}>
              {tCommon('clearFilters')}
            </Button>
          ) : manage ? (
            <Button onClick={() => openForm(null)}>
              <Building2 aria-hidden="true" />
              {t('projects.create')}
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
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="filter-project-status">{t('filters.projectStatus')}</Label>
              <Select
                id="filter-project-status"
                value={table.params.filters.status}
                onChange={(e) =>
                  table.setFilters({ ...table.params.filters, status: e.target.value })
                }
                className="sm:min-w-40"
              >
                <option value="">{tCommon('all')}</option>
                {PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`projectStatus.${s}`)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="filter-project-type">{t('filters.projectType')}</Label>
              <Select
                id="filter-project-type"
                value={table.params.filters.type}
                onChange={(e) =>
                  table.setFilters({ ...table.params.filters, type: e.target.value })
                }
                className="sm:min-w-40"
              >
                <option value="">{tCommon('all')}</option>
                {PROJECT_TYPES.map((s) => (
                  <option key={s} value={s}>
                    {t(`projectType.${s}`)}
                  </option>
                ))}
              </Select>
            </div>
          </>
        }
      />

      <ProjectFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        project={editTarget}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={t('projects.deleteTitle')}
        description={deleteTarget ? t('projects.deleteBody', { name: deleteTarget.name }) : ''}
        confirmLabel={t('projects.deleteConfirm')}
        destructive
        onConfirm={async () => {
          if (!deleteTarget) return;
          await api.deleteProject(deleteTarget.id);
          toast.success(t('toast.projectDeleted'));
          refresh();
        }}
      />
    </div>
  );
}
