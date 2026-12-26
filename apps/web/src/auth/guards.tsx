'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import type { Permission } from '@re-crm/shared';
import Link from 'next/link';
import { LoadingState } from '../components/states';
import { Button } from '../components/ui/button';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from './auth-provider';

/** Signed-in users only. Everyone else is sent to /login and returns here afterwards. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const t = useTranslations('auth.guard');
  const { status } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [status, router, pathname]);

  if (status !== 'authenticated') {
    return (
      <div className="grid min-h-dvh place-items-center">
        <LoadingState label={t('checking')} />
      </div>
    );
  }
  return <>{children}</>;
}

/**
 * Hides a page from roles without `permission`. This is a UX layer only: the API enforces the same
 * permission map on every request, so a hand-typed URL still gets nothing.
 */
export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children: ReactNode;
}) {
  const t = useTranslations('auth.guard');
  const { can } = useAuth();
  if (!can(permission)) {
    return (
      <div
        role="alert"
        className="mx-auto flex max-w-md flex-col items-center gap-3 p-10 text-center"
      >
        <ShieldAlert aria-hidden="true" className="size-10 text-muted-foreground" />
        <h1 className="text-xl font-semibold">{t('forbiddenTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('forbiddenBody')}</p>
        <Button asChild>
          <Link href="/">{t('goHome')}</Link>
        </Button>
      </div>
    );
  }
  return <>{children}</>;
}
