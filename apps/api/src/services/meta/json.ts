/**
 * JSON.parse that keeps large integers exact. Meta sends ids as JSON numbers in webhooks, and an id
 * above 2^53 would silently become a different lead. Such numbers are returned as strings.
 */
export function parseJsonExact(text: string): unknown {
  const parse = JSON.parse as (
    text: string,
    reviver: (key: string, value: unknown, ctx?: { source?: string }) => unknown,
  ) => unknown;
  return parse(text, (_key, value, ctx) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(ctx?.source ?? '')
      ? ctx?.source
      : value,
  );
}
