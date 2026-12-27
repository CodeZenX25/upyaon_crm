'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useAuth } from '../../auth/auth-provider';
import { Alert } from '../../components/ui/alert';
import { useAsync } from '../../lib/use-async';

/** Dashboard warning for administrators: a Meta token stopped working or soon will. */
export function MetaTokenAlert() {
  const { can } = useAuth();
  return can('settings:manage') ? <TokenAlerts /> : null;
}

function TokenAlerts() {
  const t = useTranslations('meta.alert');
  const format = useFormatter();
  const { api } = useAuth();
  // If this cannot load, the dashboard stays as it is; the integration page shows the error.
  const { data } = useAsync((signal) => api.metaHealth(signal), 'meta');
  return (data?.connections ?? [])
    .filter((c) => c.status === 'invalid' || c.tokenExpiringSoon)
    .map((c) => {
      const name = c.pageName ?? c.pageId;
      return (
        <Alert key={c.id} tone="error" className="flex flex-col gap-1">
          <p>
            {c.status === 'invalid' || !c.tokenExpiresAt
              ? t('invalid', { name })
              : t('soon', {
                  name,
                  date: format.dateTime(new Date(c.tokenExpiresAt), { dateStyle: 'long' }),
                })}
          </p>
          <Link href="/integrations/meta" className="w-fit font-medium underline">
            {t('open')}
          </Link>
        </Alert>
      );
    });
}
