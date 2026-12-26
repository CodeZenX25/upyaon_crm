'use client';

import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button } from './ui/button';

export function LoadingState({ label }: { label?: string }) {
  const t = useTranslations('common');
  return (
    <div role="status" className="flex flex-col items-center gap-3 p-10 text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-6 animate-spin" />
      <p className="text-sm">{label ?? t('loading')}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 p-10 text-center" data-testid="empty-state">
      <Inbox aria-hidden="true" className="size-8 text-muted-foreground" />
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  const t = useTranslations();
  return (
    <div role="alert" className="flex flex-col items-center gap-2 p-10 text-center">
      <AlertTriangle aria-hidden="true" className="size-8 text-destructive" />
      <p className="font-medium">{title ?? t('states.errorTitle')}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{message}</p>
      {onRetry && (
        <Button variant="outline" className="mt-2" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}
