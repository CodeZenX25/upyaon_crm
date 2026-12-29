'use client';

import { CalendarOff, Pencil, UserCheck, UserPlus, UserX } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ROLES, USER_STATUSES, type PublicUser } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { DataTable, type Column } from '../../components/data/data-table';
import { useServerTable } from '../../components/data/use-server-table';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import { LeaveDialog } from './leave-dialog';
import { UserFormDialog } from './user-form-dialog';

interface UserFilters {
  status: string;
  role: string;
}

const STATUS_TONE = { active: 'success', invited: 'warning', inactive: 'neutral' } as const;

export function UsersPage() {
  const t = useTranslations('users');
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('roles');
  const tStatus = useTranslations('status');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api, can, user: me } = useAuth();

  const table = useServerTable<PublicUser, UserFilters>(
    (p, signal) =>
      api.listUsers(
        {
          page: p.page,
          pageSize: p.pageSize,
          sort: p.sort,
          status: p.filters.status,
          role: p.filters.role,
        },
        signal,
      ),
    { filters: { status: '', role: '' }, sort: '-createdAt' },
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<PublicUser | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [leaveTarget, setLeaveTarget] = useState<PublicUser | null>(null);
  const [toggleTarget, setToggleTarget] = useState<PublicUser | null>(null);

  const openForm = (user: PublicUser | null) => {
    setEditTarget(user);
    setFormKey((k) => k + 1); // fresh form state per open
    setFormOpen(true);
  };

  const dateTime = (iso: string | null) =>
    iso
      ? format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
      : tCommon('never');

  const columns: Column<PublicUser>[] = [
    {
      id: 'name',
      header: t('columns.name'),
      sortKey: 'name',
      cell: (u) => <span className="font-medium">{u.name}</span>,
    },
    { id: 'email', header: t('columns.email'), sortKey: 'email', cell: (u) => u.email },
    {
      id: 'roles',
      header: t('columns.roles'),
      cell: (u) => (
        <div className="flex flex-wrap gap-1">
          {u.roles.map((r) => (
            <Badge key={r} tone="info">
              {tRoles(r)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'status',
      header: t('columns.status'),
      cell: (u) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={STATUS_TONE[u.status]}>{tStatus(u.status)}</Badge>
          {u.onLeaveUntil && (
            <Badge tone="warning">
              {t('leave.badge', {
                date: format.dateTime(new Date(u.onLeaveUntil), { dateStyle: 'medium' }),
              })}
            </Badge>
          )}
        </div>
      ),
    },
    {
      id: 'lastLogin',
      header: t('columns.lastLogin'),
      sortKey: 'lastLoginAt',
      cell: (u) => dateTime(u.lastLoginAt),
    },
    {
      id: 'created',
      header: t('columns.created'),
      sortKey: 'createdAt',
      cell: (u) => dateTime(u.createdAt),
    },
    {
      id: 'actions',
      header: tCommon('actions'),
      className: 'lg:w-28',
      cell: (u) => (
        <div className="flex gap-1">
          {can('user:update') && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('row.edit', { name: u.name })}
              onClick={() => openForm(u)}
            >
              <Pencil aria-hidden="true" />
            </Button>
          )}
          {can('lead:assign') && u.roles.some((r) => r === 'AGENT' || r === 'SALES_MANAGER') && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('leave.row', { name: u.name })}
              onClick={() => setLeaveTarget(u)}
            >
              <CalendarOff aria-hidden="true" />
            </Button>
          )}
          {can('user:deactivate') && u.id !== me?.id && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                u.status === 'inactive'
                  ? t('row.reactivate', { name: u.name })
                  : t('row.deactivate', { name: u.name })
              }
              onClick={() => setToggleTarget(u)}
            >
              {u.status === 'inactive' ? (
                <UserCheck aria-hidden="true" />
              ) : (
                <UserX aria-hidden="true" />
              )}
            </Button>
          )}
        </div>
      ),
    },
  ];

  const filtersActive = table.params.filters.status !== '' || table.params.filters.role !== '';
  const reactivating = toggleTarget?.status === 'inactive';

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground">{t('description')}</p>
        </div>
        {(can('user:create') || can('user:invite')) && (
          <Button onClick={() => openForm(null)}>
            <UserPlus aria-hidden="true" />
            {t('create')}
          </Button>
        )}
      </div>

      <DataTable
        caption={t('title')}
        columns={columns}
        rows={table.data?.items ?? []}
        getRowId={(u) => u.id}
        loading={table.loading}
        error={table.error ? toMessage(table.error) : null}
        onRetry={table.reload}
        empty={{
          title: t('empty.title'),
          description: t('empty.body'),
          action: filtersActive ? (
            <Button variant="outline" onClick={() => table.setFilters({ status: '', role: '' })}>
              {tCommon('clearFilters')}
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
              <Label htmlFor="filter-status">{t('filters.status')}</Label>
              <Select
                id="filter-status"
                value={table.params.filters.status}
                onChange={(e) =>
                  table.setFilters({ ...table.params.filters, status: e.target.value })
                }
                className="sm:min-w-40"
              >
                <option value="">{tCommon('all')}</option>
                {USER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {tStatus(s)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="filter-role">{t('filters.role')}</Label>
              <Select
                id="filter-role"
                value={table.params.filters.role}
                onChange={(e) =>
                  table.setFilters({ ...table.params.filters, role: e.target.value })
                }
                className="sm:min-w-40"
              >
                <option value="">{tCommon('all')}</option>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {tRoles(r)}
                  </option>
                ))}
              </Select>
            </div>
          </>
        }
      />

      <UserFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        user={editTarget}
        onSaved={table.reload}
      />

      {leaveTarget && (
        <LeaveDialog
          user={leaveTarget}
          onClose={() => setLeaveTarget(null)}
          onSaved={table.reload}
        />
      )}

      <ConfirmDialog
        open={toggleTarget !== null}
        onOpenChange={(open) => !open && setToggleTarget(null)}
        title={reactivating ? t('reactivate.title') : t('deactivate.title')}
        description={
          toggleTarget
            ? reactivating
              ? t('reactivate.body', { name: toggleTarget.name })
              : t('deactivate.body', { name: toggleTarget.name })
            : ''
        }
        confirmLabel={reactivating ? t('reactivate.confirm') : t('deactivate.confirm')}
        destructive={!reactivating}
        onConfirm={async () => {
          if (!toggleTarget) return;
          if (reactivating) await api.reactivateUser(toggleTarget.id);
          else await api.deactivateUser(toggleTarget.id);
          toast.success(reactivating ? t('toast.reactivated') : t('toast.deactivated'));
          table.reload();
        }}
      />
    </div>
  );
}
