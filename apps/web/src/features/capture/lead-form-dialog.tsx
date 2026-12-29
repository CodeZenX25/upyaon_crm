'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { FORM_LOCKED_FIELDS, type LeadForm, type Project } from '@re-crm/shared';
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
import { useErrorMessage } from '../../lib/use-error-message';
import { AssignmentFields } from './assignment-fields';
import {
  defaultValues,
  leadFormResolver,
  toBody,
  toUpdateBody,
  type LeadFormValues,
} from './lead-form-values';

const TEXTAREA =
  'min-h-20 w-full rounded-md border border-input bg-card px-3 py-2 text-base md:text-sm aria-[invalid=true]:border-destructive';
const CHECKBOX = 'size-4 shrink-0 accent-[var(--primary)]';

/** Create when `form` is null, edit otherwise. Re-mounted per open via `key`. */
export function LeadFormDialog({
  open,
  onOpenChange,
  form,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: LeadForm | null;
  onSaved: (form: LeadForm) => void;
}) {
  const t = useTranslations('capture');
  const tv = useTranslations('validation');
  const tCommon = useTranslations('common');
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const editing = form !== null;
  const [serverError, setServerError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);

  const canReadProjects = can('inventory:read');
  // The project picker is a convenience: the form works without it if the list cannot load.
  useEffect(() => {
    if (!open || !canReadProjects) return;
    const controller = new AbortController();
    api
      .listProjects({ page: 1, pageSize: 100, sort: 'name' }, controller.signal)
      .then((p) => !controller.signal.aborted && setProjects(p.items))
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, canReadProjects, open]);

  const resolver = useMemo(() => leadFormResolver(tv), [tv]);
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<LeadFormValues>({
    resolver,
    defaultValues: defaultValues(form, (k) => t(`fieldDefaults.${k}`), {
      consent: t('defaults.consent'),
      thanks: t('defaults.thanks'),
    }),
  });
  const fields = useWatch({ control, name: 'fields' });
  const assignStrategy = useWatch({ control, name: 'assignStrategy' });
  const errorOf = (key: string) =>
    (errors as Record<string, { message?: string } | undefined>)[key]?.message;

  async function onSubmit(values: LeadFormValues) {
    setServerError(null);
    try {
      const saved = form
        ? await api.updateLeadForm(form.id, toUpdateBody(values, form))
        : await api.createLeadForm(toBody(values));
      toast.success(editing ? t('toast.updated') : t('toast.created'));
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  const optional = tCommon('optional');
  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? t('dialog.editTitle') : t('dialog.createTitle')}</DialogTitle>
          <DialogDescription>{t('dialog.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {serverError && <Alert tone="error">{serverError}</Alert>}

          <Field label={t('fields.name')} error={errorOf('name')} required>
            {(c) => <Input {...c} autoComplete="off" {...register('name')} />}
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('fields.status')} error={errorOf('status')} required>
              {(c) => (
                <Select {...c} {...register('status')}>
                  <option value="active">{t('status.active')}</option>
                  <option value="paused">{t('status.paused')}</option>
                </Select>
              )}
            </Field>
            {canReadProjects && (
              <Field
                label={t('fields.project')}
                optionalLabel={optional}
                hint={t('hints.project')}
                error={errorOf('projectId')}
              >
                {(c) => (
                  <Select {...c} {...register('projectId')}>
                    <option value="">{tCommon('none')}</option>
                    {form?.projectId && !projects.some((p) => p.id === form.projectId) && (
                      <option value={form.projectId}>{form.projectId}</option>
                    )}
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>

          <fieldset className="flex flex-col gap-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t('fields.formFields')}</legend>
            <p className="text-xs text-muted-foreground">{t('hints.formFields')}</p>
            {fields.map((row, i) => {
              const locked = FORM_LOCKED_FIELDS.includes(row.key);
              return (
                <div
                  key={row.key}
                  className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[10rem_1fr_auto]"
                >
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className={CHECKBOX}
                      disabled={locked}
                      {...register(`fields.${i}.enabled`)}
                    />
                    {t(`fieldNames.${row.key}`)}
                  </label>
                  <Field
                    label={t('fields.fieldLabel', { field: t(`fieldNames.${row.key}`) })}
                    error={errorOf(`label:${row.key}`)}
                  >
                    {(c) => (
                      <Input
                        {...c}
                        autoComplete="off"
                        disabled={!row.enabled}
                        {...register(`fields.${i}.label`)}
                      />
                    )}
                  </Field>
                  <label className="flex items-center gap-2 pb-2 text-sm">
                    <input
                      type="checkbox"
                      className={CHECKBOX}
                      disabled={locked || !row.enabled}
                      {...register(`fields.${i}.required`)}
                    />
                    {tCommon('required')}
                  </label>
                </div>
              );
            })}
          </fieldset>

          <Field
            label={t('fields.consentText')}
            hint={t('hints.consentText')}
            error={errorOf('consentText')}
            required
          >
            {(c) => <textarea {...c} rows={3} className={TEXTAREA} {...register('consentText')} />}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className={CHECKBOX} {...register('consentWhatsapp')} />
            {t('fields.consentWhatsapp')}
          </label>

          <Field label={t('fields.thankYouMessage')} error={errorOf('thankYouMessage')} required>
            {(c) => <Input {...c} autoComplete="off" {...register('thankYouMessage')} />}
          </Field>
          <Field
            label={t('fields.thankYouUrl')}
            optionalLabel={optional}
            hint={t('hints.thankYouUrl')}
            error={errorOf('thankYouUrl')}
          >
            {(c) => <Input {...c} type="url" autoComplete="off" {...register('thankYouUrl')} />}
          </Field>

          <Field
            label={t('fields.allowedOrigins')}
            hint={t('hints.allowedOrigins')}
            error={errorOf('originsText')}
            required
          >
            {(c) => (
              <textarea
                {...c}
                rows={3}
                spellCheck={false}
                placeholder={t('placeholders.origins')}
                className={TEXTAREA}
                {...register('originsText')}
              />
            )}
          </Field>

          <AssignmentFields
            register={register}
            control={control}
            strategy={assignStrategy}
            error={errorOf('agentIds')}
          />

          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className={CHECKBOX} {...register('captchaRequired')} />
              {t('fields.captchaRequired')}
            </label>
            <p className="ps-6 text-xs text-muted-foreground">{t('hints.captcha')}</p>
          </div>

          <DialogFooter>
            <Button variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? tCommon('saving')
                : editing
                  ? tCommon('save')
                  : t('dialog.createSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
