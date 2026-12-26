'use client';

import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { Block } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Field } from '../../components/forms/field';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { useErrorMessage } from '../../lib/use-error-message';

/** Add and remove the blocks (towers / phases) of a project. */
export function BlocksDialog({
  open,
  onOpenChange,
  projectId,
  blocks,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  blocks: Block[];
  onChanged: () => void;
}) {
  const t = useTranslations('inventory');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<Block | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (trimmed === '') return setNameError(tv('required'));
    if (trimmed.length > 60) return setNameError(tv('maxLength', { max: 60 }));
    setNameError(null);
    setPending(true);
    try {
      await api.createBlock(projectId, { name: trimmed });
      setName('');
      toast.success(t('toast.blockAdded'));
      onChanged();
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('blocks.title')}</DialogTitle>
            <DialogDescription>{t('blocks.description')}</DialogDescription>
          </DialogHeader>
          {error && <Alert tone="error">{error}</Alert>}
          {blocks.length === 0 ? (
            <p className="mb-4 text-sm text-muted-foreground">{t('blocks.empty')}</p>
          ) : (
            <ul className="mb-4 divide-y rounded-md border">
              {blocks.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="font-medium">{b.name}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('blocks.remove', { name: b.name })}
                    onClick={() => setRemoving(b)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={add} noValidate className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={t('blocks.name')} error={nameError ?? undefined} required>
                {(c) => (
                  <Input
                    {...c}
                    value={name}
                    autoComplete="off"
                    onChange={(e) => setName(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Button type="submit" disabled={pending}>
              {t('blocks.add')}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={t('blocks.removeTitle')}
        description={removing ? t('blocks.removeBody', { name: removing.name }) : ''}
        confirmLabel={t('blocks.removeConfirm')}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          await api.deleteBlock(removing.id);
          toast.success(t('toast.blockRemoved'));
          onChanged();
        }}
      />
    </>
  );
}
