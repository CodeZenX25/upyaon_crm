'use client';

import { Check, Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import type { FormSnippets, LeadForm } from '@re-crm/shared';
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

type Tab = 'html' | 'embed';

/** The generated code for one form, with a copy button. Always read from the API, never rebuilt here. */
export function SnippetDialog({
  form,
  onOpenChange,
}: {
  form: LeadForm | null;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('capture.snippet');
  return (
    <Dialog open={form !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('title', { name: form?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {form && <SnippetBody key={form.id} form={form} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function SnippetBody({ form, onClose }: { form: LeadForm; onClose: () => void }) {
  const t = useTranslations('capture.snippet');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [snippets, setSnippets] = useState<FormSnippets | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [copyError, setCopyError] = useState(false);
  const [tab, setTab] = useState<Tab>('html');
  const [copied, setCopied] = useState<Tab | null>(null);

  const id = form.id;
  useEffect(() => {
    const controller = new AbortController();
    api
      .getLeadFormSnippets(id, controller.signal)
      .then((s) => !controller.signal.aborted && setSnippets(s))
      .catch((err) => !controller.signal.aborted && setLoadError(err));
    return () => controller.abort();
  }, [api, id]);

  const code = snippets ? snippets[tab] : '';
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(tab);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <>
      {loadError !== null && <Alert tone="error">{toMessage(loadError)}</Alert>}
      {copyError && <Alert tone="error">{t('copyFailed')}</Alert>}
      {!snippets && loadError === null && (
        <p role="status" className="text-sm text-muted-foreground">
          {tCommon('loading')}
        </p>
      )}
      {snippets && (
        <div className="flex flex-col gap-3">
          <div role="tablist" aria-label={t('tabs')} className="flex gap-2">
            {(['html', 'embed'] as const).map((k) => (
              <Button
                key={k}
                role="tab"
                id={`snippet-tab-${k}`}
                aria-selected={tab === k}
                aria-controls="snippet-panel"
                variant={tab === k ? 'primary' : 'outline'}
                size="sm"
                onClick={() => {
                  setTab(k);
                  setCopied(null);
                }}
              >
                {t(`tab.${k}`)}
              </Button>
            ))}
          </div>
          <div id="snippet-panel" role="tabpanel" aria-labelledby={`snippet-tab-${tab}`}>
            <p className="mb-2 text-sm text-muted-foreground">{t(`help.${tab}`)}</p>
            <textarea
              readOnly
              aria-label={t(`tab.${tab}`)}
              value={code}
              rows={14}
              spellCheck={false}
              className="w-full rounded-md border border-input bg-muted px-3 py-2 font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
          <Alert>{t('origins', { origins: form.allowedOrigins.join(', ') })}</Alert>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {tCommon('close')}
        </Button>
        <Button disabled={!snippets} onClick={copy}>
          {copied === tab ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied === tab ? t('copied') : t('copy')}
        </Button>
      </DialogFooter>
    </>
  );
}
