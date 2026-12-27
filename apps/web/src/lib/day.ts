/** Between a date input ("2026-12-31", the user's own time zone) and a moment for the API. */
export const startOfDay = (day: string): string | null =>
  day ? new Date(`${day}T00:00:00`).toISOString() : null;
export const endOfDay = (day: string): string | null =>
  day ? new Date(`${day}T23:59:59.999`).toISOString() : null;

export function toDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
