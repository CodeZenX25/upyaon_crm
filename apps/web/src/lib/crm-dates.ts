import { useFormatter } from 'next-intl';

/** The CRM's own time zone. Dates are stored in UTC and shown in this one, wherever the browser is. */
export const CRM_TIME_ZONE = 'Asia/Dhaka';

export function useCrmDates() {
  const format = useFormatter();
  return {
    date: (iso: string) =>
      format.dateTime(new Date(iso), { dateStyle: 'medium', timeZone: CRM_TIME_ZONE }),
    dateTime: (iso: string) =>
      format.dateTime(new Date(iso), {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: CRM_TIME_ZONE,
      }),
  };
}
