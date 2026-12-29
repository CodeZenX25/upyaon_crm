'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import { PROJECT_STATUSES, PROJECT_TYPES, type Project } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { zodResolver } from '../../components/forms/zod-resolver';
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
import { ProjectFormSchema, toProjectBody, type ProjectFormValues } from './schemas';

const toInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** Create when `project` is null, edit otherwise. Re-mounted per open via `key`. */
export function ProjectFormDialog({
  open,
  onOpenChange,
  project,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: Project | null;
  onSaved: (project: Project) => void;
}) {
  const t = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const editing = project !== null;
  const [serverError, setServerError] = useState<string | null>(null);

  const resolver: Resolver<ProjectFormValues> = zodResolver<ProjectFormValues>(
    ProjectFormSchema,
    tv,
  );
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ProjectFormValues>({
    resolver,
    defaultValues: {
      name: project?.name ?? '',
      city: project?.location.city ?? '',
      area: project?.location.area ?? '',
      address: project?.location.address ?? '',
      type: project?.type ?? 'RESIDENTIAL',
      status: project?.status ?? 'UPCOMING',
      launchDate: toInput(project?.launchDate ?? null),
      priceMin: project?.priceRange ? String(project.priceRange.min) : '',
      priceMax: project?.priceRange ? String(project.priceRange.max) : '',
      totalUnits: project?.totalUnits ? String(project.totalUnits) : '',
      brochureUrl: project?.brochureUrl ?? '',
      description: project?.description ?? '',
    },
  });

  async function onSubmit(values: ProjectFormValues) {
    setServerError(null);
    try {
      const body = toProjectBody(values);
      const saved = project
        ? await api.updateProject(project.id, body)
        : await api.createProject(body);
      toast.success(editing ? t('toast.projectUpdated') : t('toast.projectCreated'));
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  const optional = tCommon('optional');
  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {editing ? t('projectForm.editTitle') : t('projectForm.createTitle')}
          </DialogTitle>
          <DialogDescription className="sr-only">{t('projects.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {serverError && <Alert tone="error">{serverError}</Alert>}
          <Field label={t('fields.projectName')} error={errors.name?.message} required>
            {(c) => <Input {...c} autoComplete="off" {...register('name')} />}
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('fields.city')} error={errors.city?.message} required>
              {(c) => <Input {...c} autoComplete="off" {...register('city')} />}
            </Field>
            <Field label={t('fields.area')} optionalLabel={optional} error={errors.area?.message}>
              {(c) => <Input {...c} autoComplete="off" {...register('area')} />}
            </Field>
          </div>
          <Field
            label={t('fields.address')}
            optionalLabel={optional}
            error={errors.address?.message}
          >
            {(c) => <Input {...c} autoComplete="off" {...register('address')} />}
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('fields.projectType')} error={errors.type?.message} required>
              {(c) => (
                <Select {...c} {...register('type')}>
                  {PROJECT_TYPES.map((v) => (
                    <option key={v} value={v}>
                      {t(`projectType.${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fields.projectStatus')} error={errors.status?.message} required>
              {(c) => (
                <Select {...c} {...register('status')}>
                  {PROJECT_STATUSES.map((v) => (
                    <option key={v} value={v}>
                      {t(`projectStatus.${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field
            label={t('fields.totalUnits')}
            optionalLabel={optional}
            hint={t('projectForm.totalUnitsHint')}
            error={errors.totalUnits?.message}
          >
            {(c) => (
              <Input {...c} inputMode="numeric" autoComplete="off" {...register('totalUnits')} />
            )}
          </Field>
          <Field
            label={t('fields.launchDate')}
            optionalLabel={optional}
            error={errors.launchDate?.message}
          >
            {(c) => <Input {...c} type="date" {...register('launchDate')} />}
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label={t('fields.priceMin')}
              optionalLabel={optional}
              error={errors.priceMin?.message}
            >
              {(c) => (
                <Input {...c} inputMode="numeric" autoComplete="off" {...register('priceMin')} />
              )}
            </Field>
            <Field
              label={t('fields.priceMax')}
              optionalLabel={optional}
              error={errors.priceMax?.message}
            >
              {(c) => (
                <Input {...c} inputMode="numeric" autoComplete="off" {...register('priceMax')} />
              )}
            </Field>
          </div>
          <Field
            label={t('fields.brochureUrl')}
            optionalLabel={optional}
            hint={t('projectForm.brochureHint')}
            error={errors.brochureUrl?.message}
          >
            {(c) => <Input {...c} type="url" autoComplete="off" {...register('brochureUrl')} />}
          </Field>
          <Field
            label={t('fields.description')}
            optionalLabel={optional}
            error={errors.description?.message}
          >
            {(c) => (
              <textarea
                {...c}
                rows={4}
                className="min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-base md:text-sm aria-[invalid=true]:border-destructive"
                {...register('description')}
              />
            )}
          </Field>
          <DialogFooter>
            <Button variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? tCommon('saving')
                : editing
                  ? tCommon('save')
                  : t('projectForm.createSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
