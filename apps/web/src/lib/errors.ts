import { ApiClientError, NETWORK_ERROR_CODE, UNKNOWN_ERROR_CODE } from './api/client';

/** Minimal shape of next-intl's `t` for the "errors" namespace. */
export interface ErrorTranslator {
  (key: string): string;
  has: (key: string) => boolean;
}

/**
 * Turns any thrown value into a translated, user-safe sentence. Server messages are never shown:
 * only the stable error `code` is mapped through the translation files (namespace "errors").
 */
export function errorMessage(err: unknown, t: ErrorTranslator): string {
  const code = err instanceof ApiClientError ? err.code : UNKNOWN_ERROR_CODE;
  if (code === NETWORK_ERROR_CODE) return t('NETWORK');
  return t.has(code) ? t(code) : t(UNKNOWN_ERROR_CODE);
}
