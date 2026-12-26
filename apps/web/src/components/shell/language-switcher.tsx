'use client';

import { Languages } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { setLocaleAction } from '../../i18n/actions';
import type { Locale } from '../../i18n/config';
import { Button } from '../ui/button';

export function LanguageSwitcher() {
  const t = useTranslations('topbar');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const target: Locale = locale === 'en' ? 'bn' : 'en';

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await setLocaleAction(target);
          router.refresh();
        })
      }
    >
      <Languages aria-hidden="true" />
      {/* Accessible name = visible text (WCAG 2.5.3 "label in name") + the full instruction. */}
      <span lang={target}>{target === 'bn' ? 'বাংলা' : 'English'}</span>
      <span className="sr-only">
        {target === 'bn' ? t('switchToBangla') : t('switchToEnglish')}
      </span>
    </Button>
  );
}
