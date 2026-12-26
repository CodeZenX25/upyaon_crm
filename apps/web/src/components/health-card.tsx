'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { fetchHealthState, type HealthState } from '../lib/health';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';

export function HealthCard() {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const [state, setState] = useState<HealthState | 'loading'>('loading');

  const check = useCallback(async (signal?: AbortSignal) => {
    setState('loading');
    const result = await fetchHealthState(signal);
    if (!signal?.aborted) setState(result);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);

  const label =
    state === 'loading'
      ? t('apiChecking')
      : state === 'healthy'
        ? t('apiHealthy')
        : state === 'unhealthy'
          ? t('apiUnhealthy')
          : t('apiUnreachable');

  return (
    <Card aria-labelledby="api-status-heading" role="region">
      <CardHeader>
        <CardTitle id="api-status-heading" className="text-base">
          {t('apiStatus')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p
          role="status"
          data-testid="api-status"
          data-state={state}
          className={cn(
            'rounded-md px-3 py-2 font-medium',
            state === 'healthy' && 'bg-success-soft text-success',
            state === 'loading' && 'bg-muted text-foreground',
            (state === 'unhealthy' || state === 'unreachable') && 'bg-danger-soft text-destructive',
          )}
        >
          {label}
        </p>
        {(state === 'unhealthy' || state === 'unreachable') && (
          <Button className="mt-3" onClick={() => void check()}>
            {tCommon('retry')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
