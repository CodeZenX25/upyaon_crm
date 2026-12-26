'use client';

import { useTranslations } from 'next-intl';
import { errorMessage, type ErrorTranslator } from './errors';

export function useErrorMessage(): (err: unknown) => string {
  const t = useTranslations('errors');
  return (err) => errorMessage(err, t as unknown as ErrorTranslator);
}
