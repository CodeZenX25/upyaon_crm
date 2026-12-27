'use client';

import { ListChecks, Plus, RefreshCw } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { META_JOB_ERRORS, type MetaConnection, type MetaHealth } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { useAsync } from '../../lib/use-async';
import { useErrorMessage } from '../../lib/use-error-message';
import { cn } from '../../lib/utils';
import { ConnectDialog } from './connect-dialog';
import { FailedJobs } from './failed-jobs';

function Fact({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex flex-col gap-0.5', className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

export function MetaHealthPage() {
  const t = useTranslations('meta');
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const admin = can('settings:manage');
  const health = useAsync((signal) => api.metaHealth(signal), 'meta');
  // Remounts the failed-leads table when the person asks for fresh data.
  const [refreshes, setRefreshes] = useState(0);
  const [dialog, setDialog] = useState<{ n: number; open: boolean; of: MetaConnection | null }>({
    n: 0,
    open: false,
    of: null,
  });
  const [removing, setRemoving] = useState<MetaConnection | null>(null);
  const openDialog = (of: MetaConnection | null) =>
    setDialog((d) => ({ n: d.n + 1, open: true, of }));

  async function reconcile(c: MetaConnection) {
    try {
      await api.reconcileMetaPage(c.id);
      toast.success(t('toast.checking'));
      health.reload();
    } catch (err) {
      toast.error(toMessage(err));
    }
  }

  const { data } = health;
  const configured = data?.missingConfig.length === 0;
  const connectButton = admin && configured && (
    <Button onClick={() => openDialog(null)}>
      <Plus aria-hidden="true" />
      {t('connect')}
    </Button>
  );

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="max-w-2xl text-muted-foreground">{t('description')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={health.loading}
            onClick={() => {
              health.reload();
              setRefreshes((n) => n + 1);
            }}
          >
            <RefreshCw aria-hidden="true" />
            {t('refresh')}
          </Button>
          <Button variant="outline" asChild>
            <Link href="/integrations/meta/forms">
              <ListChecks aria-hidden="true" />
              {t('openForms')}
            </Link>
          </Button>
        </div>
      </div>

      {health.error !== null && (
        <ErrorState message={toMessage(health.error)} onRetry={health.reload} />
      )}
      {!data && health.error === null && <LoadingState />}
      {data && (
        <>
          {!configured && (
            <Alert tone="error">
              {t('notConfigured', { names: data.missingConfig.join(', ') })}
            </Alert>
          )}
          <Activity health={data} />
          <section aria-labelledby="meta-pages-title" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="meta-pages-title" className="text-lg font-semibold">
                {t('pages')}
              </h2>
              {data.connections.length > 0 && connectButton}
            </div>
            {data.connections.length === 0 && (
              <Card>
                <EmptyState
                  title={t('noPagesTitle')}
                  description={t('noPagesBody')}
                  action={connectButton || undefined}
                />
              </Card>
            )}
            {data.connections.map((c) => (
              <ConnectionCard
                key={c.id}
                connection={c}
                admin={admin}
                onReplace={() => openDialog(c)}
                onRemove={() => setRemoving(c)}
                onReconcile={() => reconcile(c)}
              />
            ))}
          </section>
          <FailedJobs key={refreshes} onRetried={health.reload} />
        </>
      )}

      <ConnectDialog
        key={dialog.n}
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        connection={dialog.of}
        onSaved={() => {
          health.reload();
          setRefreshes((n) => n + 1); // a new token also restarts failed leads
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t('disconnectTitle')}
        description={
          removing ? t('disconnectBody', { name: removing.pageName ?? removing.pageId }) : ''
        }
        confirmLabel={t('disconnect')}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          await api.disconnectMetaPage(removing.id);
          toast.success(t('toast.disconnected'));
          health.reload();
        }}
      />
    </div>
  );
}

function useDateTime() {
  const format = useFormatter();
  return (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
}

function Activity({ health }: { health: MetaHealth }) {
  const t = useTranslations('meta');
  const format = useFormatter();
  const when = useDateTime();
  const { lastEvent } = health;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('activity')}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Fact label={t('lastEvent')}>
            {lastEvent ? (
              <>
                {when(lastEvent.receivedAt)}
                <span className="block text-sm text-muted-foreground">
                  {t(`eventStatus.${lastEvent.status}`)}
                  {', '}
                  {t(`origin.${lastEvent.origin}`)}
                </span>
              </>
            ) : (
              t('noEvent')
            )}
          </Fact>
          <Fact label={t('pending')}>{format.number(health.pendingJobs)}</Fact>
          <Fact label={t('failed')}>
            <Badge tone={health.failedJobs > 0 ? 'danger' : 'success'}>
              {format.number(health.failedJobs)}
            </Badge>
          </Fact>
          <Fact label={t('webhookUrl')} className="sm:col-span-3">
            <code className="text-sm break-all">{health.webhookUrl}</code>
            <span className="block text-sm text-muted-foreground">{t('webhookHelp')}</span>
          </Fact>
        </dl>
      </CardContent>
    </Card>
  );
}

function ConnectionCard({
  connection: c,
  admin,
  onReplace,
  onRemove,
  onReconcile,
}: {
  connection: MetaConnection;
  admin: boolean;
  onReplace: () => void;
  onRemove: () => void;
  onReconcile: () => void;
}) {
  const t = useTranslations('meta');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const when = useDateTime();
  const run = c.lastRun;
  const runError = META_JOB_ERRORS.find((e) => e === run?.errorCode) ?? 'OTHER';
  return (
    <Card data-testid={`meta-page-${c.pageId}`}>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <CardTitle as="h3" className="text-base">
          {c.pageName ?? t('page', { id: c.pageId })}
        </CardTitle>
        <Badge tone={c.status === 'active' ? 'success' : 'danger'}>{t(`status.${c.status}`)}</Badge>
        {c.status === 'active' && c.tokenExpiringSoon && (
          <Badge tone="warning">{t('tokenSoon')}</Badge>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {c.status === 'invalid' && <Alert tone="error">{t('invalidHelp')}</Alert>}
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Fact label={t('dialog.pageId')}>{c.pageId}</Fact>
          <Fact label={t('tokenExpires')}>
            {c.tokenExpiresAt
              ? format.dateTime(new Date(c.tokenExpiresAt), { dateStyle: 'medium' })
              : t('tokenNever')}
          </Fact>
          <Fact label={t('webhook')}>
            {c.webhookSubscribed ? t('subscribed') : t('notSubscribed')}
          </Fact>
          <Fact label={t('tokenChecked')}>
            {c.tokenCheckedAt ? when(c.tokenCheckedAt) : tCommon('never')}
          </Fact>
          <Fact label={t('reconcile')} className="sm:col-span-2">
            {run ? (
              <>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      run.status === 'completed'
                        ? 'success'
                        : run.status === 'failed'
                          ? 'danger'
                          : 'info'
                    }
                  >
                    {t(`run.${run.status}`)}
                  </Badge>
                  {when(run.finishedAt ?? run.startedAt)}
                </span>
                {run.status === 'completed' && (
                  <span className="block">
                    {t('runResult', {
                      leads: run.leadsChecked,
                      forms: run.formsChecked,
                      missing: run.missing,
                    })}
                  </span>
                )}
                {run.status === 'failed' && (
                  <span className="block">{t(`jobError.${runError}`)}</span>
                )}
              </>
            ) : (
              t('notRun')
            )}
            <span className="block text-sm text-muted-foreground">{t('reconcileHelp')}</span>
          </Fact>
        </dl>
        {admin && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onReconcile}>
              {t('reconcileNow')}
            </Button>
            <Button size="sm" variant="outline" onClick={onReplace}>
              {t('replaceToken')}
            </Button>
            <Button size="sm" variant="outline" onClick={onRemove}>
              {t('disconnect')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
