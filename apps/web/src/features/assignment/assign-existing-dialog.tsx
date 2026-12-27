'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../auth/auth-provider';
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
import { useErrorMessage } from '../../lib/use-error-message';
import { AgentSelect } from './agent-select';
import type { SourceRef } from './rule-dialog';

/** Give the waiting leads of one source to an agent: count first, then confirm. */
export function AssignExistingDialog({
  source,
  agent,
  onClose,
  onDone,
}: {
  source: SourceRef;
  agent?: { id: string; name: string | null };
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('assignment.existing');
  const tAgent = useTranslations('assignment.agent');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [agentId, setAgentId] = useState(agent?.id ?? '');
  const [agentName, setAgentName] = useState(agent?.name ?? '');
  const [count, setCount] = useState<number | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMissing(!agentId);
    if (!agentId) return;
    setPending(true);
    setError(null);
    try {
      const { matchType, metaId } = source;
      const dryRun = count === null;
      const r = await api.assignExistingLeads({ matchType, metaId, agentId, dryRun });
      if (dryRun) setCount(r.matched);
      else {
        toast.success(t('done', { count: r.assigned }));
        onDone();
        onClose();
        return;
      }
    } catch (err) {
      setError(toMessage(err));
    }
    setPending(false);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body', { name: source.name ?? source.metaId })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {error && <Alert tone="error">{error}</Alert>}
          <AgentSelect
            value={agentId}
            currentName={agentName}
            disabled={pending}
            error={missing && !agentId ? tAgent('required') : undefined}
            onChange={(id, name) => {
              setAgentId(id);
              setAgentName(name);
              setCount(null); // a count belongs to the choice it was made for
            }}
          />
          {count !== null && <Alert>{t('count', { count, name: agentName })}</Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending || count === 0}>
              {pending ? tCommon('loading') : count === null ? t('check') : t('confirm', { count })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
