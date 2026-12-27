'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { PublicUser } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { endOfDay, toDay } from '../../lib/day';
import { useErrorMessage } from '../../lib/use-error-message';

/** Someone on leave gets no automatic leads until the day after their last day away. */
export function LeaveDialog({
  user,
  onClose,
  onSaved,
}: {
  user: PublicUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('users.leave');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const today = toDay(new Date().toISOString());
  const [day, setDay] = useState(toDay(user.onLeaveUntil));
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save(until: string | null) {
    setPending(true);
    setError(null);
    try {
      await api.setLeave(user.id, { until });
      toast.success(until ? t('saved') : t('ended'));
      onSaved();
      onClose();
    } catch (err) {
      setError(toMessage(err));
      setPending(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const bad = !day || day < today;
    setInvalid(bad);
    if (!bad) void save(endOfDay(day));
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title', { name: user.name })}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {error && <Alert tone="error">{error}</Alert>}
          <Field label={t('lastDay')} error={invalid ? t('invalid') : undefined} required>
            {(c) => (
              <Input
                {...c}
                type="date"
                min={today}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            )}
          </Field>
          <DialogFooter>
            {user.onLeaveUntil && (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void save(null)}
              >
                {t('end')}
              </Button>
            )}
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? tCommon('saving') : tCommon('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
