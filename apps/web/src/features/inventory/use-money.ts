'use client';

import { useFormatter } from 'next-intl';

/** Prices are whole Bangladeshi taka. */
export function useMoney(): (amount: number) => string {
  const format = useFormatter();
  return (amount) =>
    format.number(amount, { style: 'currency', currency: 'BDT', maximumFractionDigits: 0 });
}
