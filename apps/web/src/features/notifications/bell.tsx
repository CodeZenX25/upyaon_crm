'use client';

import { Bell } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { useAuth } from '../../auth/auth-provider';
import { useAsync } from '../../lib/use-async';

/** Fired after notifications were read, so the number in the header follows. */
export const NOTIFICATIONS_CHANGED = 'recrm:notifications-changed';
const EVERY_MS = 60_000;

/** Link to the notifications with the number of unread ones. Asks again every minute. */
export function NotificationBell() {
  const t = useTranslations('notifications');
  const { api } = useAuth();
  const pathname = usePathname();
  // If this fails the bell simply shows no number; the page itself shows the error.
  const { data, reload } = useAsync(
    (signal) => api.listNotifications({ page: 1, pageSize: 1 }, signal),
    pathname,
  );
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, EVERY_MS);
    window.addEventListener(NOTIFICATIONS_CHANGED, reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_CHANGED, reload);
    };
  }, [reload]);
  const unread = data?.unread ?? 0;

  return (
    <Link
      href="/notifications"
      aria-label={unread > 0 ? t('openUnread', { count: unread }) : t('open')}
      className="relative flex size-10 items-center justify-center rounded-md hover:bg-muted"
    >
      <Bell aria-hidden="true" className="size-5" />
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute end-0 top-0 min-w-5 rounded-full bg-primary px-1 text-center text-xs font-semibold text-primary-foreground"
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
