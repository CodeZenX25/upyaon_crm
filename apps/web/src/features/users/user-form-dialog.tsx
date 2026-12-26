'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm, useWatch, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import { PASSWORD_MIN_LENGTH, ROLES, type PublicUser, type Role } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { PasswordInput } from '../../components/forms/password-input';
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
import { useErrorMessage } from '../../lib/use-error-message';
import { CreateFormSchema, EditFormSchema, InviteFormSchema, type UserFormValues } from './schemas';

/** Create (or invite) when `user` is null, edit otherwise. Re-mounted per open via `key`. */
export function UserFormDialog({
  open,
  onOpenChange,
  user,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: PublicUser | null;
  onSaved: () => void;
}) {
  const t = useTranslations('users');
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('roles');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const { api, can } = useAuth();
  const editing = user !== null;
  const [serverError, setServerError] = useState<string | null>(null);

  // The schema depends on the mode and on the "send invite" toggle, so it is chosen per validation.
  const resolver: Resolver<UserFormValues> = (values, context, options) => {
    const schema = editing
      ? EditFormSchema
      : values.sendInvite
        ? InviteFormSchema
        : CreateFormSchema;
    return zodResolver<UserFormValues>(schema, tv)(values, context, options);
  };

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<UserFormValues>({
    resolver,
    defaultValues: {
      name: user?.name ?? '',
      email: user?.email ?? '',
      phone: user?.phone ?? '',
      roles: user?.roles ?? [],
      password: '',
      sendInvite: false,
    },
  });
  const sendInvite = useWatch({ control, name: 'sendInvite' });
  const canEditRoles = !editing || can('user:assignRole');

  async function onSubmit(values: UserFormValues) {
    setServerError(null);
    try {
      if (user) {
        const parsed = EditFormSchema.parse(values);
        const patch: { name?: string; email?: string; phone?: string | null } = {};
        if (parsed.name !== user.name) patch.name = parsed.name;
        if (parsed.email !== user.email) patch.email = parsed.email;
        if (parsed.phone !== user.phone) patch.phone = parsed.phone;
        if (Object.keys(patch).length > 0) await api.updateUser(user.id, patch);
        const rolesChanged =
          can('user:assignRole') &&
          [...parsed.roles].sort().join() !== [...user.roles].sort().join();
        if (rolesChanged) await api.assignRoles(user.id, { roles: parsed.roles });
        toast.success(t('toast.updated'));
      } else if (values.sendInvite) {
        await api.inviteUser(InviteFormSchema.parse(values));
        toast.success(t('toast.invited'));
      } else {
        await api.createUser(CreateFormSchema.parse(values));
        toast.success(t('toast.created'));
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription className="sr-only">{t('description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {serverError && <Alert tone="error">{serverError}</Alert>}
          <Field label={t('form.name')} error={errors.name?.message} required>
            {(c) => <Input {...c} autoComplete="off" {...register('name')} />}
          </Field>
          <Field label={t('form.email')} error={errors.email?.message} required>
            {(c) => <Input {...c} type="email" autoComplete="off" {...register('email')} />}
          </Field>
          <Field
            label={t('form.phone')}
            optionalLabel={tCommon('optional')}
            hint={t('form.phoneHint')}
            error={errors.phone?.message}
          >
            {(c) => (
              <Input {...c} type="tel" inputMode="tel" autoComplete="off" {...register('phone')} />
            )}
          </Field>

          {canEditRoles && (
            <fieldset
              className="flex flex-col gap-2"
              aria-describedby={errors.roles ? 'roles-error' : undefined}
            >
              <legend className="mb-1 text-sm font-medium">{t('form.roles')}</legend>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {ROLES.map((role: Role) => (
                  <label key={role} className="flex min-h-10 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      value={role}
                      className="size-4 accent-[var(--primary)]"
                      {...register('roles')}
                    />
                    {tRoles(role)}
                  </label>
                ))}
              </div>
              {errors.roles && (
                <p id="roles-error" className="text-sm text-destructive">
                  {errors.roles.message}
                </p>
              )}
            </fieldset>
          )}

          {!editing && (
            <>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--primary)]"
                  {...register('sendInvite')}
                />
                {t('form.sendInvite')}
              </label>
              {!sendInvite && (
                <Field
                  label={t('form.password')}
                  hint={t('form.passwordHint', { min: PASSWORD_MIN_LENGTH })}
                  error={errors.password?.message}
                  required
                >
                  {(c) => (
                    <PasswordInput {...c} autoComplete="new-password" {...register('password')} />
                  )}
                </Field>
              )}
            </>
          )}

          <DialogFooter>
            <Button variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? tCommon('saving')
                : editing
                  ? tCommon('save')
                  : sendInvite
                    ? t('form.inviteSubmit')
                    : t('form.createSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
