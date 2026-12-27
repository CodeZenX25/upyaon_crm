'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  RULE_FALLBACKS,
  SOURCE_MATCH_TYPES,
  SourceRuleBodySchema,
  type RuleFallback,
  type SourceMatchType,
  type SourceRule,
} from '@re-crm/shared';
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
import { Select } from '../../components/ui/select';
import { endOfDay, startOfDay, toDay } from '../../lib/day';
import { useAsync } from '../../lib/use-async';
import { useErrorMessage } from '../../lib/use-error-message';
import { AgentSelect } from './agent-select';

const BY_HAND = '__id__';
export interface SourceRef {
  matchType: SourceMatchType;
  metaId: string;
  name: string | null;
}

/** Create a rule (optionally for a given source) or edit one. Mount it fresh per opening. */
export function RuleDialog({
  rule,
  source,
  onClose,
  onSaved,
}: {
  rule: SourceRule | null;
  source?: SourceRef;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('assignment');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [matchType, setMatchType] = useState(rule?.matchType ?? source?.matchType ?? 'AD');
  const [metaId, setMetaId] = useState(rule?.metaId ?? source?.metaId ?? '');
  const [metaName, setMetaName] = useState(rule?.metaName ?? source?.name ?? '');
  const [byHand, setByHand] = useState(false);
  const [agentId, setAgentId] = useState(rule?.agentId ?? '');
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [fallback, setFallback] = useState<RuleFallback>(rule?.fallback ?? 'ROUND_ROBIN');
  const [from, setFrom] = useState(toDay(rule?.validFrom));
  const [to, setTo] = useState(toDay(rule?.validTo));
  const [active, setActive] = useState(rule?.active ?? true);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const known = useAsync((signal) => api.listKnownSources(matchType, signal), matchType);
  // While another type loads, the old list is still there: do not offer it.
  const sources = known.loading ? [] : (known.data ?? []);
  const typing =
    byHand || known.error !== null || (!known.loading && known.data?.length === 0 && !metaId);

  const parsed = SourceRuleBodySchema.safeParse({
    matchType,
    metaId,
    metaName: metaName.trim() || null,
    agentId,
    priority: Number(priority),
    active,
    fallback,
    validFrom: startOfDay(from),
    validTo: endOfDay(to),
  });
  const bad = new Set(parsed.success ? [] : parsed.error.issues.map((i) => String(i.path[0])));
  const problem = (field: string, message: string) =>
    submitted && bad.has(field) ? message : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!parsed.success) return;
    setPending(true);
    setError(null);
    try {
      if (rule) await api.updateSourceRule(rule.id, parsed.data);
      else await api.createSourceRule(parsed.data);
      toast.success(t('toast.saved'));
      onSaved();
      onClose();
    } catch (err) {
      setError(toMessage(err));
      setPending(false);
    }
  }

  function pick(value: string) {
    setByHand(value === BY_HAND);
    setMetaId(value === BY_HAND ? '' : value);
    setMetaName(sources.find((s) => s.metaId === value)?.name ?? '');
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{rule ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription>{t('form.body')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {error && <Alert tone="error">{error}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('form.matchType')}>
              {(c) => (
                <Select
                  {...c}
                  value={matchType}
                  onChange={(e) => {
                    setMatchType(e.target.value as SourceMatchType);
                    pick('');
                  }}
                >
                  {SOURCE_MATCH_TYPES.map((m) => (
                    <option key={m} value={m}>
                      {t(`type.${m}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={t('form.source')}
              error={typing ? undefined : problem('metaId', t('form.sourceRequired'))}
              hint={known.error ? t('form.sourcesError') : undefined}
            >
              {(c) => (
                <Select
                  {...c}
                  value={typing ? BY_HAND : metaId}
                  onChange={(e) => pick(e.target.value)}
                >
                  <option value="">
                    {known.loading ? tCommon('loading') : t('form.chooseSource')}
                  </option>
                  {metaId && !typing && !sources.some((s) => s.metaId === metaId) && (
                    <option value={metaId}>{metaName || metaId}</option>
                  )}
                  {sources.map((s) => (
                    <option key={s.metaId} value={s.metaId}>
                      {[s.name ?? s.metaId, s.campaignName].filter(Boolean).join(' · ')}
                    </option>
                  ))}
                  <option value={BY_HAND}>{t('form.byHand')}</option>
                </Select>
              )}
            </Field>
            {typing && (
              <>
                <Field
                  label={t('form.id')}
                  required
                  hint={t('form.idHint')}
                  error={problem('metaId', t('form.idInvalid'))}
                >
                  {(c) => (
                    <Input
                      {...c}
                      autoComplete="off"
                      value={metaId}
                      onChange={(e) => {
                        setByHand(true);
                        setMetaId(e.target.value);
                      }}
                    />
                  )}
                </Field>
                <Field label={t('form.name')} optionalLabel={tCommon('optional')}>
                  {(c) => (
                    <Input
                      {...c}
                      autoComplete="off"
                      maxLength={200}
                      value={metaName}
                      onChange={(e) => setMetaName(e.target.value)}
                    />
                  )}
                </Field>
              </>
            )}
            <AgentSelect
              value={agentId}
              onChange={setAgentId}
              currentName={rule?.agentName}
              error={problem('agentId', t('agent.required'))}
            />
            <Field label={t('form.fallback')} hint={t('form.fallbackHint')}>
              {(c) => (
                <Select
                  {...c}
                  value={fallback}
                  onChange={(e) => setFallback(e.target.value as RuleFallback)}
                >
                  {RULE_FALLBACKS.map((f) => (
                    <option key={f} value={f}>
                      {t(`fallback.${f}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('form.from')} optionalLabel={tCommon('optional')}>
              {(c) => (
                <Input {...c} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              )}
            </Field>
            <Field
              label={t('form.to')}
              optionalLabel={tCommon('optional')}
              error={problem('validTo', t('form.datesInvalid'))}
            >
              {(c) => (
                <Input {...c} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              )}
            </Field>
            <Field
              label={t('form.priority')}
              hint={t('form.priorityHint')}
              error={problem('priority', t('form.priorityInvalid'))}
            >
              {(c) => (
                <Input
                  {...c}
                  type="number"
                  min={1}
                  max={1000}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              )}
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
            {t('form.active')}
          </label>
          <DialogFooter>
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
