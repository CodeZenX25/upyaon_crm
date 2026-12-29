'use client';

import { Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SOURCE_MATCH_TYPES, type SourceRule } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useAsync } from '../../lib/use-async';
import { useErrorMessage } from '../../lib/use-error-message';
import { AssignExistingDialog } from './assign-existing-dialog';
import { RuleDialog, type SourceRef } from './rule-dialog';
import { SourceName, UnmatchedSources } from './unmatched-sources';

type Open =
  | { kind: 'rule'; rule: SourceRule | null; source?: SourceRef }
  | { kind: 'existing'; source: SourceRef; agent?: { id: string; name: string | null } }
  | null;

/** Which agent gets the leads of which ad, ad set, campaign or form. */
export function AssignmentPage() {
  const t = useTranslations('assignment');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [open, setOpen] = useState<Open>(null);
  const [removing, setRemoving] = useState<SourceRule | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const config = useAsync((signal) => api.assignmentConfig(signal), 'config');
  const table = useServerTable<SourceRule, { matchType: string }>(
    (p, signal) =>
      api.listSourceRules(
        { page: p.page, pageSize: p.pageSize, sort: p.sort, matchType: p.filters.matchType },
        signal,
      ),
    { filters: { matchType: '' }, sort: '-createdAt' },
  );
  const changed = () => {
    table.reload();
    setChanges((n) => n + 1); // the report below depends on the rules
  };
  const nameOf = (r: SourceRule) => r.metaName ?? r.metaId;
  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  async function toggle(r: SourceRule) {
    setBusy(r.id);
    try {
      await api.updateSourceRule(r.id, { active: !r.active });
      toast.success(r.active ? t('toast.disabled') : t('toast.enabled'));
      changed();
    } catch (err) {
      toast.error(toMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const columns: Column<SourceRule>[] = [
    {
      id: 'type',
      header: t('columns.type'),
      sortKey: 'matchType',
      cell: (r) => t(`type.${r.matchType}`),
    },
    {
      id: 'source',
      header: t('columns.source'),
      sortKey: 'metaName',
      cell: (r) => <SourceName name={r.metaName} id={r.metaId} />,
    },
    {
      id: 'agent',
      header: t('columns.agent'),
      cell: (r) => (
        <div className="flex flex-col items-start gap-1">
          <span>{r.agentName ?? t('agent.otherTeam')}</span>
          {r.agentState && r.agentState !== 'available' && (
            <Badge tone="warning">{t(`agentState.${r.agentState}`)}</Badge>
          )}
        </div>
      ),
    },
    { id: 'fallback', header: t('columns.fallback'), cell: (r) => t(`fallback.${r.fallback}`) },
    {
      id: 'priority',
      header: t('columns.priority'),
      sortKey: 'priority',
      cell: (r) => format.number(r.priority),
    },
    {
      id: 'state',
      header: t('columns.state'),
      cell: (r) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={r.active ? 'success' : 'neutral'}>
            {r.active ? t('state.on') : t('state.off')}
          </Badge>
          {(r.validFrom || r.validTo) && (
            <span className="text-xs text-muted-foreground">
              {r.validFrom && r.validTo
                ? t('state.between', { from: day(r.validFrom), to: day(r.validTo) })
                : r.validFrom
                  ? t('state.from', { date: day(r.validFrom) })
                  : t('state.until', { date: day(r.validTo as string) })}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'actions',
      header: tCommon('actions'),
      cell: (r) =>
        r.canEdit && (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={busy === r.id}
              aria-label={t(r.active ? 'row.disable' : 'row.enable', { name: nameOf(r) })}
              onClick={() => void toggle(r)}
            >
              {r.active ? t('state.disable') : t('state.enable')}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('row.edit', { name: nameOf(r) })}
              onClick={() => setOpen({ kind: 'rule', rule: r })}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('existing.openOne', { name: nameOf(r) })}
              onClick={() =>
                setOpen({
                  kind: 'existing',
                  source: { matchType: r.matchType, metaId: r.metaId, name: r.metaName },
                  agent:
                    r.agentState === 'unavailable'
                      ? undefined
                      : { id: r.agentId, name: r.agentName },
                })
              }
            >
              <UserPlus aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('row.delete', { name: nameOf(r) })}
              onClick={() => setRemoving(r)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ),
    },
  ];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8">
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">{t('title')}</h1>
            <p className="max-w-2xl text-muted-foreground">{t('description')}</p>
          </div>
          <Button onClick={() => setOpen({ kind: 'rule', rule: null })}>
            <Plus aria-hidden="true" />
            {t('create')}
          </Button>
        </div>
        {config.data?.enabled === false && <Alert tone="error">{t('switchedOff')}</Alert>}
        <DataTable
          caption={t('title')}
          columns={columns}
          rows={table.data?.items ?? []}
          getRowId={(r) => r.id}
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
          toolbar={
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-type">{t('columns.type')}</Label>
              <Select
                id="rule-type"
                className="sm:min-w-40"
                value={table.params.filters.matchType}
                onChange={(e) => table.setFilters({ matchType: e.target.value })}
              >
                <option value="">{tCommon('all')}</option>
                {SOURCE_MATCH_TYPES.map((m) => (
                  <option key={m} value={m}>
                    {t(`type.${m}`)}
                  </option>
                ))}
              </Select>
            </div>
          }
        />
      </section>

      <UnmatchedSources
        key={changes}
        onCreateRule={(source) => setOpen({ kind: 'rule', rule: null, source })}
        onAssign={(source) => setOpen({ kind: 'existing', source })}
      />

      {open?.kind === 'rule' && (
        <RuleDialog
          rule={open.rule}
          source={open.source}
          onClose={() => setOpen(null)}
          onSaved={changed}
        />
      )}
      {open?.kind === 'existing' && (
        <AssignExistingDialog
          source={open.source}
          agent={open.agent}
          onClose={() => setOpen(null)}
          onDone={changed}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('delete.title')}
        description={removing ? t('delete.body', { name: nameOf(removing) }) : ''}
        confirmLabel={t('delete.confirm')}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          await api.deleteSourceRule(removing.id);
          toast.success(t('toast.deleted'));
          changed();
        }}
      />
    </div>
  );
}
