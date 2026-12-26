'use client';

import { Lock, LockOpen, Pencil, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { UNIT_TRANSITIONS, type Block, type Unit, type UnitStatus } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Select } from '../../components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet';
import { useErrorMessage } from '../../lib/use-error-message';
import { UnitStatusBadge } from './status';
import { useMoney } from './use-money';

export const HOLD_OPTIONS_MINUTES = [15, 30, 60, 120, 240, 1440] as const;
type ManualTarget = 'AVAILABLE' | 'BOOKED' | 'SOLD';
const isManualTarget = (s: UnitStatus): s is ManualTarget => s !== 'HELD';

/**
 * Everything about one unit, plus the actions this person may take. What is offered comes from the
 * shared state machine and the person's permissions; the API enforces both again, so a stale screen
 * can never do something forbidden (it just gets a translated error and the unit is reloaded).
 */
export function UnitDrawer({
  unit,
  blocks,
  open,
  onOpenChange,
  onChanged,
  onEdit,
}: {
  unit: Unit | null;
  blocks: Block[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new state of the unit, or null when it was deleted. */
  onChanged: (unit: Unit | null) => void;
  onEdit: (unit: Unit) => void;
}) {
  const t = useTranslations('inventory');
  const format = useFormatter();
  const money = useMoney();
  const toMessage = useErrorMessage();
  const { api, can, user } = useAuth();
  const [minutes, setMinutes] = useState<number>(60);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ManualTarget | 'DELETE' | null>(null);

  const unitId = unit?.id;
  useEffect(() => {
    // A different unit (or a reopened drawer) starts clean.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the shown unit changes
    setError(null);
  }, [unitId, open]);

  if (!unit) return null;
  const manage = can('inventory:manage');
  const mine = unit.holdBy !== null && unit.holdBy === user?.id;
  const block = blocks.find((b) => b.id === unit.blockId);
  const canHold = can('inventory:hold') && unit.status === 'AVAILABLE';
  const canRelease = unit.status === 'HELD' && (manage || (mine && can('inventory:hold')));
  const targets = manage
    ? UNIT_TRANSITIONS[unit.status]
        .filter(isManualTarget)
        .filter((s) => !(unit.status === 'HELD' && s === 'AVAILABLE'))
    : [];

  async function run(action: () => Promise<Unit | null>, success: string) {
    if (!unit) return;
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      toast.success(success);
      onChanged(next);
    } catch (err) {
      setError(toMessage(err));
      // The screen was out of date (someone else acted first): show the unit as it really is now.
      try {
        onChanged(await api.getUnit(unit.id));
      } catch {
        onChanged(null);
      }
    } finally {
      setBusy(false);
    }
  }

  const detail = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end font-medium">{value}</dd>
    </div>
  );

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent aria-describedby="unit-drawer-description">
          <SheetHeader>
            <SheetTitle>{t('drawer.title', { unitNo: unit.unitNo })}</SheetTitle>
            <SheetDescription id="unit-drawer-description">
              {t('drawer.description')}
            </SheetDescription>
          </SheetHeader>

          <div>
            <UnitStatusBadge status={unit.status} />
          </div>

          {error && <Alert tone="error">{error}</Alert>}

          <dl className="divide-y text-sm">
            {detail(t('fields.block'), block?.name ?? t('fields.noBlock'))}
            {detail(t('fields.unitType'), t(`unitType.${unit.unitType}`))}
            {detail(t('fields.floor'), format.number(unit.floor))}
            {detail(t('fields.sizeSqft'), format.number(unit.sizeSqft))}
            {detail(t('fields.bedrooms'), format.number(unit.bedrooms))}
            {detail(
              t('fields.facing'),
              unit.facing ? t(`facing.${unit.facing}`) : t('fields.noFacing'),
            )}
            {detail(t('fields.price'), money(unit.price))}
            {unit.status === 'HELD' &&
              unit.holdUntil &&
              detail(
                t('drawer.heldUntil'),
                format.dateTime(new Date(unit.holdUntil), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              )}
            {unit.status === 'HELD' &&
              detail(t('drawer.heldBy'), mine ? t('drawer.you') : t('drawer.someoneElse'))}
          </dl>

          {canHold && (
            <section
              aria-labelledby="hold-heading"
              className="flex flex-col gap-2 rounded-md border p-3"
            >
              <h3 id="hold-heading" className="font-medium">
                {t('drawer.holdTitle')}
              </h3>
              <p className="text-sm text-muted-foreground">{t('drawer.holdBody')}</p>
              <div className="flex items-end gap-2">
                <div className="flex flex-1 flex-col gap-1.5">
                  <Label htmlFor="hold-minutes">{t('drawer.holdFor')}</Label>
                  <Select
                    id="hold-minutes"
                    value={minutes}
                    onChange={(e) => setMinutes(Number(e.target.value))}
                  >
                    {HOLD_OPTIONS_MINUTES.map((m) => (
                      <option key={m} value={m}>
                        {t(`drawer.duration.m${m}`)}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button
                  disabled={busy}
                  onClick={() => run(() => api.holdUnit(unit.id, { minutes }), t('toast.held'))}
                >
                  <Lock aria-hidden="true" />
                  {t('drawer.hold')}
                </Button>
              </div>
            </section>
          )}

          <div className="flex flex-col gap-2">
            {canRelease && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run(() => api.releaseUnit(unit.id), t('toast.released'))}
              >
                <LockOpen aria-hidden="true" />
                {t('drawer.release')}
              </Button>
            )}
            {targets.map((target) => (
              <Button
                key={target}
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm(target)}
              >
                {t(`drawer.action.${target}`)}
              </Button>
            ))}
            {manage && unit.status !== 'SOLD' && (
              <Button variant="outline" disabled={busy} onClick={() => onEdit(unit)}>
                <Pencil aria-hidden="true" />
                {t('drawer.edit')}
              </Button>
            )}
            {manage && unit.status === 'AVAILABLE' && (
              <Button variant="destructive" disabled={busy} onClick={() => setConfirm('DELETE')}>
                <Trash2 aria-hidden="true" />
                {t('drawer.delete')}
              </Button>
            )}
            {unit.status === 'SOLD' && (
              <p className="text-sm text-muted-foreground">{t('drawer.soldNote')}</p>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(next) => !next && setConfirm(null)}
        title={confirm === 'DELETE' ? t('drawer.deleteTitle') : t('drawer.changeTitle')}
        description={
          confirm === 'DELETE'
            ? t('drawer.deleteBody', { unitNo: unit.unitNo })
            : confirm
              ? t('drawer.changeBody', { unitNo: unit.unitNo, status: t(`unitStatus.${confirm}`) })
              : ''
        }
        confirmLabel={confirm === 'DELETE' ? t('drawer.deleteConfirm') : t('drawer.changeConfirm')}
        destructive={confirm === 'DELETE'}
        onConfirm={async () => {
          if (confirm === null) return;
          if (confirm === 'DELETE') {
            await api.deleteUnit(unit.id);
            toast.success(t('toast.unitDeleted'));
            onChanged(null);
          } else {
            const next = await api.changeUnitStatus(unit.id, { status: confirm });
            toast.success(t('toast.statusChanged'));
            onChanged(next);
          }
        }}
      />
    </>
  );
}
