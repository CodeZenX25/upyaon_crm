'use client';

import { Menu } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { cn } from '../../lib/utils';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet';
import { isActive, splitMobileNav, type NavItem } from './nav-items';

const SLOT =
  'flex min-h-14 w-full flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium';

/** Phone navigation: a bottom bar, plus a "More" sheet for the items that do not fit. */
export function MobileNav({ items, pathname }: { items: NavItem[]; pathname: string }) {
  const t = useTranslations('nav');
  const [open, setOpen] = useState(false);
  const { bar, more } = splitMobileNav(items);
  const inMore = more.some((i) => isActive(pathname, i.href));

  return (
    <>
      <nav
        aria-label={t('mobile')}
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="flex">
          {bar.map(({ id, href, labelKey, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <li key={id} className="min-w-0 flex-1">
                <Link
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(SLOT, active ? 'text-primary' : 'text-muted-foreground')}
                >
                  <Icon aria-hidden="true" className="size-5 shrink-0" />
                  <span className="max-w-full truncate">{t(labelKey)}</span>
                </Link>
              </li>
            );
          })}
          {more.length > 0 && (
            <li className="min-w-0 flex-1">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(true)}
                className={cn(SLOT, inMore ? 'text-primary' : 'text-muted-foreground')}
              >
                <Menu aria-hidden="true" className="size-5 shrink-0" />
                <span className="max-w-full truncate">{t('more')}</span>
              </button>
            </li>
          )}
        </ul>
      </nav>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          aria-describedby={undefined}
          className="inset-x-0 inset-y-auto bottom-0 max-h-[80dvh] max-w-none rounded-t-xl border-s-0 border-t pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:hidden"
        >
          <SheetHeader>
            <SheetTitle>{t('more')}</SheetTitle>
          </SheetHeader>
          <ul className="flex flex-col gap-1">
            {more.map(({ id, href, labelKey, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={id}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setOpen(false)}
                    className={cn(
                      'flex min-h-12 items-center gap-3 rounded-md px-3 font-medium hover:bg-muted',
                      active && 'bg-accent text-accent-foreground',
                    )}
                  >
                    <Icon aria-hidden="true" className="size-5 shrink-0" />
                    {t(labelKey)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </SheetContent>
      </Sheet>
    </>
  );
}
