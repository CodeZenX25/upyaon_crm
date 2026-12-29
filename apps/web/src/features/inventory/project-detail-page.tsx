'use client';

import { ArrowLeft, ExternalLink, FileUp, Layers, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  UNIT_TYPES,
  type Block,
  type InventoryStats,
  type Project,
  type Unit,
  type UnitStatus,
} from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { useServerTable } from '../../components/data/use-server-table';
import { ErrorState, LoadingState } from '../../components/states';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useAsync } from '../../lib/use-async';
import { useErrorMessage } from '../../lib/use-error-message';
import { BlocksDialog } from './blocks-dialog';
import { GridPagination, StatusFilter, UnitGrid } from './inventory-grid';
import { ImportWizard } from './import-wizard';
import { ProjectFormDialog } from './project-form-dialog';
import { UnitDrawer } from './unit-drawer';
import { UnitFormDialog } from './unit-form-dialog';
import { useMoney } from './use-money';

interface Filters {
  status: UnitStatus | '';
  blockId: string;
  unitType: string;
}
const EMPTY: Filters = { status: '', blockId: '', unitType: '' };
const GRID_PAGE_SIZE = 60;

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const t = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const money = useMoney();
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const manage = can('inventory:manage');

  const project = useAsync<Project>((signal) => api.getProject(projectId, signal), projectId);
  const blocksQ = useAsync<Block[]>((signal) => api.listBlocks(projectId, signal), projectId);
  const statsQ = useAsync<InventoryStats>(
    (signal) => api.inventoryStats(projectId, signal),
    projectId,
  );
  const blocks = blocksQ.data ?? [];
  const stats = statsQ.data?.projects[0] ?? null;

  const table = useServerTable<Unit, Filters>(
    (p, signal) =>
      api.listUnits(
        projectId,
        {
          page: p.page,
          pageSize: p.pageSize,
          sort: p.sort,
          status: p.filters.status,
          blockId: p.filters.blockId,
          unitType: p.filters.unitType,
        },
        signal,
      ),
    { filters: EMPTY, pageSize: GRID_PAGE_SIZE, sort: 'floor,unitNo' },
  );
  const refreshUnits = () => {
    table.reload();
    statsQ.reload();
  };

  const [selected, setSelected] = useState<Unit | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [unitFormOpen, setUnitFormOpen] = useState(false);
  const [unitFormKey, setUnitFormKey] = useState(0);
  const [editUnit, setEditUnit] = useState<Unit | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectFormKey, setProjectFormKey] = useState(0);
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const openUnitForm = (unit: Unit | null) => {
    setEditUnit(unit);
    setUnitFormKey((k) => k + 1);
    setUnitFormOpen(true);
  };

  if (project.loading && !project.data) return <LoadingState />;
  if (project.error || !project.data)
    return (
      <div className="mx-auto max-w-6xl">
        <ErrorState message={toMessage(project.error)} onRetry={project.reload} />
      </div>
    );
  const p = project.data;
  const filters = table.params.filters;
  const filtered = filters.status !== '' || filters.blockId !== '' || filters.unitType !== '';
  const where = [p.location.area, p.location.city].filter(Boolean).join(', ');

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <Link
          href="/projects"
          className="inline-flex min-h-10 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4 rtl:rotate-180" />
          {t('detail.back')}
        </Link>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <h1 className="text-2xl font-semibold break-words">{p.name}</h1>
            <p className="text-muted-foreground">{where}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="info">{t(`projectType.${p.type}`)}</Badge>
              <Badge tone="neutral">{t(`projectStatus.${p.status}`)}</Badge>
              {p.priceRange && (
                <span className="text-sm">
                  {t('detail.priceRange', {
                    min: money(p.priceRange.min),
                    max: money(p.priceRange.max),
                  })}
                </span>
              )}
              {p.totalUnits && (
                <span className="text-sm">
                  {t('detail.planned', { count: format.number(p.totalUnits) })}
                </span>
              )}
              {p.launchDate && (
                <span className="text-sm">
                  {t('detail.launch', {
                    date: format.dateTime(new Date(p.launchDate), {
                      dateStyle: 'medium',
                      timeZone: 'UTC',
                    }),
                  })}
                </span>
              )}
              {p.brochureUrl && (
                <a
                  href={p.brochureUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
                >
                  {t('detail.brochure')}
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </a>
              )}
            </div>
            {p.description && <p className="max-w-3xl text-sm">{p.description}</p>}
          </div>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setProjectFormKey((k) => k + 1);
                  setProjectFormOpen(true);
                }}
              >
                <Pencil aria-hidden="true" />
                {t('detail.editProject')}
              </Button>
              <Button variant="outline" onClick={() => setBlocksOpen(true)}>
                <Layers aria-hidden="true" />
                {t('detail.blocks')}
              </Button>
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <FileUp aria-hidden="true" />
                {t('detail.import')}
              </Button>
              <Button onClick={() => openUnitForm(null)}>
                <Plus aria-hidden="true" />
                {t('detail.addUnit')}
              </Button>
            </div>
          )}
        </div>
      </div>

      <section aria-labelledby="inventory-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="inventory-heading" className="text-lg font-semibold">
            {t('detail.inventory')}
          </h2>
          {stats && (
            <p className="text-sm text-muted-foreground" data-testid="sold-out">
              {t('detail.soldOut', {
                percent: format.number(stats.soldOutPercent / 100, {
                  style: 'percent',
                  maximumFractionDigits: 1,
                }),
              })}
            </p>
          )}
        </div>

        <StatusFilter
          value={filters.status}
          counts={stats?.counts ?? null}
          onChange={(status) => table.setFilters({ ...filters, status })}
        />

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="filter-block">{t('filters.block')}</Label>
            <Select
              id="filter-block"
              value={filters.blockId}
              onChange={(e) => table.setFilters({ ...filters, blockId: e.target.value })}
              className="sm:min-w-40"
            >
              <option value="">{tCommon('all')}</option>
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="filter-unit-type">{t('filters.unitType')}</Label>
            <Select
              id="filter-unit-type"
              value={filters.unitType}
              onChange={(e) => table.setFilters({ ...filters, unitType: e.target.value })}
              className="sm:min-w-40"
            >
              <option value="">{tCommon('all')}</option>
              {UNIT_TYPES.map((u) => (
                <option key={u} value={u}>
                  {t(`unitType.${u}`)}
                </option>
              ))}
            </Select>
          </div>
          {filtered && (
            <Button variant="ghost" onClick={() => table.setFilters(EMPTY)}>
              {tCommon('clearFilters')}
            </Button>
          )}
        </div>

        <UnitGrid
          units={table.data?.items ?? []}
          loading={table.loading}
          error={table.error ? toMessage(table.error) : null}
          onRetry={table.reload}
          filtered={filtered}
          selectedId={drawerOpen ? selected?.id : null}
          onSelect={(unit) => {
            setSelected(unit);
            setDrawerOpen(true);
          }}
          emptyAction={
            filtered ? (
              <Button variant="outline" onClick={() => table.setFilters(EMPTY)}>
                {tCommon('clearFilters')}
              </Button>
            ) : manage ? (
              <Button onClick={() => setImportOpen(true)}>
                <FileUp aria-hidden="true" />
                {t('detail.import')}
              </Button>
            ) : undefined
          }
        />

        <GridPagination
          page={table.params.page}
          totalPages={table.data?.totalPages ?? 0}
          total={table.data?.total ?? 0}
          loading={table.loading}
          onPageChange={table.setPage}
        />
      </section>

      <UnitDrawer
        unit={selected}
        blocks={blocks}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        onChanged={(next) => {
          refreshUnits();
          if (next) setSelected(next);
          else setDrawerOpen(false);
        }}
        onEdit={(unit) => {
          setDrawerOpen(false);
          openUnitForm(unit);
        }}
      />

      <UnitFormDialog
        key={unitFormKey}
        open={unitFormOpen}
        onOpenChange={setUnitFormOpen}
        projectId={projectId}
        blocks={blocks}
        unit={editUnit}
        onSaved={() => {
          refreshUnits();
        }}
      />

      <ProjectFormDialog
        key={`p${projectFormKey}`}
        open={projectFormOpen}
        onOpenChange={setProjectFormOpen}
        project={p}
        onSaved={() => project.reload()}
      />

      <BlocksDialog
        open={blocksOpen}
        onOpenChange={setBlocksOpen}
        projectId={projectId}
        blocks={blocks}
        onChanged={() => blocksQ.reload()}
      />

      <ImportWizard
        key={`import-${importOpen}`}
        open={importOpen}
        onOpenChange={setImportOpen}
        projectId={projectId}
        onImported={refreshUnits}
      />
    </div>
  );
}
