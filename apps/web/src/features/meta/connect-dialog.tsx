'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ConnectMetaPageBodySchema, type MetaConnection } from '@re-crm/shared';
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
import { useErrorMessage } from '../../lib/use-error-message';

type Key = 'pageId' | 'appId' | 'accessToken';

/** Connect a page, or give a connected one a new token. Mount with a new `key` for each opening. */
export function ConnectDialog({
  open,
  onOpenChange,
  connection,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: MetaConnection | null;
  onSaved: () => void;
}) {
  const t = useTranslations('meta');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [values, setValues] = useState<Record<Key, string>>({
    pageId: connection?.pageId ?? '',
    appId: connection?.appId ?? '',
    accessToken: '',
  });
  const [invalid, setInvalid] = useState<ReadonlySet<Key>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = ConnectMetaPageBodySchema.safeParse(values);
    if (!parsed.success) {
      setInvalid(new Set(parsed.error.issues.map((i) => i.path[0] as Key)));
      return;
    }
    setInvalid(new Set());
    setError(null);
    setPending(true);
    try {
      const saved = await api.connectMetaPage(parsed.data);
      if (saved.webhookSubscribed) toast.success(t('toast.connected'));
      else toast.warning(t('toast.connectedNoWebhook'));
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setPending(false);
    }
  }

  const input = (key: Key, label: string, message: string) => (
    <Field label={label} required error={invalid.has(key) ? message : undefined}>
      {(control) => (
        <Input
          {...control}
          // The token is a secret: hidden while typing and never offered by the browser.
          type={key === 'accessToken' ? 'password' : 'text'}
          inputMode={key === 'accessToken' ? undefined : 'numeric'}
          autoComplete={key === 'accessToken' ? 'new-password' : 'off'}
          readOnly={key === 'pageId' && connection !== null}
          value={values[key]}
          onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
        />
      )}
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{connection ? t('replaceToken') : t('dialog.title')}</DialogTitle>
          <DialogDescription>{t('dialog.body')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {error && <Alert tone="error">{error}</Alert>}
          {input('pageId', t('dialog.pageId'), t('dialog.idError'))}
          {input('appId', t('dialog.appId'), t('dialog.idError'))}
          {input('accessToken', t('dialog.token'), t('dialog.tokenError'))}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? tCommon('saving') : connection ? t('replaceToken') : t('dialog.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
