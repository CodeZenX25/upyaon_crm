'use client';

import { useTranslations } from 'next-intl';
import type { UnitStatus } from '@re-crm/shared';
import { Badge } from '../../components/ui/badge';

export const UNIT_STATUS_TONE = {
  AVAILABLE: 'success',
  HELD: 'warning',
  BOOKED: 'info',
  SOLD: 'neutral',
} as const satisfies Record<UnitStatus, 'success' | 'warning' | 'info' | 'neutral'>;

/** Accent stripe on a unit card: colour is never the only signal (the status text is always shown). */
export const UNIT_STATUS_STRIPE: Record<UnitStatus, string> = {
  AVAILABLE: 'border-s-success',
  HELD: 'border-s-warning',
  BOOKED: 'border-s-primary',
  SOLD: 'border-s-muted-foreground',
};

export function UnitStatusBadge({ status }: { status: UnitStatus }) {
  const t = useTranslations('inventory.unitStatus');
  return <Badge tone={UNIT_STATUS_TONE[status]}>{t(status)}</Badge>;
}
