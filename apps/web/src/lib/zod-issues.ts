import type { z } from 'zod';

export type FieldTranslator = (key: string, values?: Record<string, string | number>) => string;

/**
 * The shared zod schemas carry English messages (they are API messages). The UI never shows them:
 * each issue is mapped to a key in the "validation" translation namespace.
 */
export function translateIssue(issue: z.core.$ZodIssue, t: FieldTranslator): string {
  const field = String(issue.path[0] ?? '');
  switch (issue.code) {
    case 'invalid_type':
      return t('required');
    case 'too_small':
      if (field === 'roles') return t('roles');
      if (Number(issue.minimum) <= 1) return t('required');
      return t('minLength', { min: Number(issue.minimum) });
    case 'too_big':
      return t('maxLength', { max: Number(issue.maximum) });
    case 'invalid_format':
      if (issue.format === 'email') return t('email');
      if (field === 'phone') return t('phone');
      return t('invalid');
    case 'custom':
      if (/common/i.test(issue.message)) return t('tooCommon');
      if (/blank/i.test(issue.message)) return t('blank');
      if (/match/i.test(issue.message)) return t('mismatch');
      return t('invalid');
    default:
      return t('invalid');
  }
}
