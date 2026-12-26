'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { LoginBodySchema, type LoginBody } from '@re-crm/shared';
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
import { Input } from '../../components/ui/input';
import { safeNext } from '../../lib/safe-redirect';
import { useErrorMessage } from '../../lib/use-error-message';

export function LoginForm() {
  const t = useTranslations('auth.login');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const { status, login, sessionEnded } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginBody>({
    resolver: zodResolver(LoginBodySchema, tv),
    defaultValues: { email: '', password: '' },
  });

  // Already signed in (or just signed in): go where the user was heading.
  useEffect(() => {
    if (status === 'authenticated') router.replace(next);
  }, [status, next, router]);

  async function onSubmit(values: LoginBody) {
    setServerError(null);
    try {
      await login(values);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {sessionEnded && !serverError && <Alert tone="info">{t('sessionExpired')}</Alert>}
          {serverError && <Alert tone="error">{serverError}</Alert>}
          <Field label={t('email')} error={errors.email?.message} required>
            {(c) => (
              <Input
                {...c}
                type="email"
                autoComplete="username"
                inputMode="email"
                {...register('email')}
              />
            )}
          </Field>
          <Field label={t('password')} error={errors.password?.message} required>
            {(c) => (
              <PasswordInput {...c} autoComplete="current-password" {...register('password')} />
            )}
          </Field>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? t('submitting') : t('submit')}
          </Button>
          <Link
            href="/forgot-password"
            className="text-center text-sm font-medium text-primary underline"
          >
            {t('forgot')}
          </Link>
        </form>
      </CardContent>
    </Card>
  );
}
