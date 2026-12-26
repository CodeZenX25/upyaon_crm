'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { PASSWORD_MIN_LENGTH, PasswordSchema } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { PasswordInput } from '../../components/forms/password-input';
import { zodResolver } from '../../components/forms/zod-resolver';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { useErrorMessage } from '../../lib/use-error-message';

const FormSchema = z
  .object({ newPassword: PasswordSchema, confirmPassword: z.string() })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: 'passwords must match',
    path: ['confirmPassword'],
  });
type FormValues = z.infer<typeof FormSchema>;

/** Reset and invite links carry the one-time token in the URL fragment: #token=... */
function readToken(): string | null {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return params.get('token');
}

export function ResetPasswordForm() {
  const t = useTranslations('auth.reset');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  // Read once: React StrictMode runs effects twice in development and the first run clears the hash.
  const tokenRef = useRef<string | null | undefined>(undefined);
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema, tv),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  useEffect(() => {
    tokenRef.current ??= readToken();
    const found = tokenRef.current;
    setToken(found);
    // Keep the secret out of history entries, screenshots and shared URLs.
    if (found) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function onSubmit(values: FormValues) {
    if (!token) return;
    setServerError(null);
    try {
      await api.resetPassword({ token, newPassword: values.newPassword });
      setDone(true);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  if (token === undefined) return null; // fragment not read yet

  if (done) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h1" className="text-2xl">
            {t('successTitle')}
          </CardTitle>
          <CardDescription>{t('successBody')}</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginLink />
        </CardContent>
      </Card>
    );
  }

  if (token === null) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h1" className="text-2xl">
            {t('title')}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert tone="error">{t('missingToken')}</Alert>
          <Button asChild>
            <Link href="/forgot-password">{t('requestNew')}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description', { min: PASSWORD_MIN_LENGTH })}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {serverError && <Alert tone="error">{serverError}</Alert>}
          <Field label={t('newPassword')} error={errors.newPassword?.message} required>
            {(c) => (
              <PasswordInput {...c} autoComplete="new-password" {...register('newPassword')} />
            )}
          </Field>
          <Field label={t('confirmPassword')} error={errors.confirmPassword?.message} required>
            {(c) => (
              <PasswordInput {...c} autoComplete="new-password" {...register('confirmPassword')} />
            )}
          </Field>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? t('submitting') : t('submit')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function LoginLink() {
  const t = useTranslations('auth.forgot');
  return (
    <Button asChild className="w-full">
      <Link href="/login">{t('backToLogin')}</Link>
    </Button>
  );
}
