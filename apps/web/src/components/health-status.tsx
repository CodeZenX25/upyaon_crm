'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchHealthState, type HealthState } from '../lib/health';
import { messages, type Locale } from '../lib/messages';

export function HealthStatus() {
  const [locale, setLocale] = useState<Locale>('en');
  const [state, setState] = useState<HealthState | 'loading'>('loading');
  const t = messages[locale];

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
      ? t.checking
      : state === 'healthy'
        ? t.healthy
        : state === 'unhealthy'
          ? t.unhealthy
          : t.unreachable;
  const color =
    state === 'healthy'
      ? 'bg-emerald-100 text-emerald-900'
      : state === 'loading'
        ? 'bg-slate-200 text-slate-900'
        : 'bg-red-100 text-red-900';

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <button
          type="button"
          lang={locale === 'en' ? 'bn' : 'en'}
          aria-label={t.languageLabel}
          onClick={() => setLocale(locale === 'en' ? 'bn' : 'en')}
          className="rounded-md border border-slate-400 px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {t.language}
        </button>
      </header>
      <section aria-labelledby="api-status-heading" className="rounded-lg bg-white p-4 shadow-sm">
        <h2 id="api-status-heading" className="mb-2 text-sm font-medium text-slate-700">
          {t.apiStatus}
        </h2>
        <p
          role="status"
          data-testid="api-status"
          data-state={state}
          className={`rounded-md px-3 py-2 font-medium ${color}`}
        >
          {label}
        </p>
        {(state === 'unhealthy' || state === 'unreachable') && (
          <button
            type="button"
            onClick={() => void check()}
            className="mt-3 rounded-md bg-slate-900 px-3 py-2 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t.retry}
          </button>
        )}
      </section>
    </main>
  );
}
