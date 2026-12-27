'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  META_FORM_FIELDS,
  type MetaForm,
  type MetaFormField,
  type MetaFormMapping,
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
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';

/** Which question of a Meta form fills which lead field. Mount with a new `key` per form. */
export function MetaFormDialog({
  form,
  onClose,
  onSaved,
}: {
  form: MetaForm;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('meta');
  const tFields = useTranslations('capture.import.fields');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [mapping, setMapping] = useState<MetaFormMapping>(form.mapping);
  const [consent, setConsent] = useState({
    consentMarketing: form.consentMarketing,
    consentWhatsapp: form.consentWhatsapp,
  });
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const labelOf = (q: MetaForm['questions'][number]) => q.label || q.key;
  const used = Object.values(mapping);
  const kept = form.questions.filter((q) => !used.includes(q.key));
  const problem = (field: MetaFormField): string | undefined => {
    const key = mapping[field];
    if (field === 'phone' && !key) return submitted ? t('forms.phoneRequired') : undefined;
    return key && used.filter((k) => k === key).length > 1 ? t('forms.twice') : undefined;
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!mapping.phone || new Set(used).size !== used.length) return;
    setPending(true);
    setError(null);
    try {
      await api.updateMetaForm(form.id, { mapping, ...consent });
      toast.success(t('toast.formSaved'));
      onSaved();
      onClose();
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setPending(false);
    }
  }

  const choose = (field: MetaFormField, key: string) =>
    setMapping((m) => {
      const next = { ...m };
      if (key) next[field] = key;
      else delete next[field];
      return next;
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('forms.dialogTitle', { name: form.name ?? form.formId })}</DialogTitle>
          <DialogDescription>{t('forms.dialogBody')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {error && <Alert tone="error">{error}</Alert>}
          {form.questions.length === 0 && <Alert>{t('forms.noQuestions')}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {META_FORM_FIELDS.map((field) => (
              <Field
                key={field}
                label={tFields(field)}
                required={field === 'phone'}
                optionalLabel={field === 'phone' ? tCommon('required') : undefined}
                error={problem(field)}
              >
                {(control) => (
                  <Select
                    {...control}
                    value={mapping[field] ?? ''}
                    onChange={(e) => choose(field, e.target.value)}
                  >
                    <option value="">{t('forms.notMapped')}</option>
                    {form.questions.map((q) => (
                      <option key={q.key} value={q.key}>
                        {labelOf(q)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ))}
          </div>
          {kept.length > 0 && (
            <p className="text-sm break-words" data-testid="kept-questions">
              {t('forms.kept', { questions: kept.map(labelOf).join(', ') })}
            </p>
          )}
          <fieldset className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t('forms.consent')}</legend>
            <p className="text-sm text-muted-foreground">{t('forms.consentHelp')}</p>
            {(['consentMarketing', 'consentWhatsapp'] as const).map((k) => (
              <label key={k} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4"
                  checked={consent[k]}
                  onChange={(e) => setConsent((c) => ({ ...c, [k]: e.target.checked }))}
                />
                {t(`forms.${k}`)}
              </label>
            ))}
          </fieldset>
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
