import type { FieldErrors, FieldValues, Resolver } from 'react-hook-form';
import type { z } from 'zod';
import { translateIssue, type FieldTranslator } from '../../lib/zod-issues';

/**
 * react-hook-form resolver backed by a shared zod schema, with translated messages.
 * The same schemas validate on the server, so client and server can never disagree.
 */
export function zodResolver<T extends FieldValues>(
  schema: z.ZodType,
  t: FieldTranslator,
): Resolver<T> {
  return (values) => {
    const result = schema.safeParse(values);
    if (result.success) return { values: result.data as T, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.map(String).join('.') || 'root';
      // An empty input is "required" whatever the schema rule that tripped first (e.g. email format).
      const input = (values as Record<string, unknown>)[String(issue.path[0] ?? '')];
      const empty = issue.path.length === 1 && (input === '' || input == null);
      errors[key] ??= {
        type: issue.code,
        message: empty ? t('required') : translateIssue(issue, t),
      };
    }
    return { values: {}, errors: errors as FieldErrors<T> };
  };
}
