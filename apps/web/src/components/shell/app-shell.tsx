'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuth } from '../../auth/auth-provider';
import { NotificationBell } from '../../features/notifications/bell';
import { cn } from '../../lib/utils';
import { LanguageSwitcher } from './language-switcher';
import { MobileNav } from './mobile-nav';
import { isActive, visibleNavItems } from './nav-items';
import { UserMenu } from './user-menu';

export function AppShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations();
  const pathname = usePathname();
  const { can } = useAuth();
  const items = visibleNavItems(can);

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:start-2 focus:top-2"
      >
        {t('app.skipToContent')}
      </a>

      {/* Desktop sidebar */}
      <aside className="hidden border-e bg-card md:block">
        <div className="sticky top-0 flex h-dvh flex-col gap-6 p-4">
          <p className="px-3 pt-2 text-xl font-semibold">{t('app.name')}</p>
          <nav aria-label={t('nav.main')}>
            <ul className="flex flex-col gap-1">
              {items.map(({ id, href, labelKey, icon: Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={id}>
                    <Link
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium hover:bg-muted',
                        active && 'bg-accent text-accent-foreground',
                      )}
                    >
                      <Icon aria-hidden="true" className="size-4" />
                      {t(`nav.${labelKey}`)}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b bg-card px-4 py-2">
          <p className="text-lg font-semibold md:invisible">{t('app.name')}</p>
          <div className="flex items-center gap-2">
            <NotificationBell />
            <LanguageSwitcher />
            <UserMenu />
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="flex-1 p-4 pb-[calc(6rem+env(safe-area-inset-bottom))] md:p-8 md:pb-8"
        >
          {children}
        </main>
      </div>

      <MobileNav items={items} pathname={pathname} />
    </div>
  );
}
