'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { ForgotPasswordBodySchema, type ForgotPasswordBody } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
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
import { useErrorMessage } from '../../lib/use-error-message';

export function ForgotPasswordForm() {
  const t = useTranslations('auth.forgot');
  const tv = useTranslations('validation');
  const tLogin = useTranslations('auth.login');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const [sent, setSent] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordBody>({
    resolver: zodResolver(ForgotPasswordBodySchema, tv),
    defaultValues: { email: '' },
  });

  async function onSubmit(values: ForgotPasswordBody) {
    setServerError(null);
    try {
      await api.forgotPassword(values);
      setSent(true);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          {sent ? t('sentTitle') : t('title')}
        </CardTitle>
        <CardDescription>{sent ? t('sentBody') : t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {sent ? (
          <Button asChild className="w-full">
            <Link href="/login">{t('backToLogin')}</Link>
          </Button>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
            {serverError && <Alert tone="error">{serverError}</Alert>}
            <Field label={tLogin('email')} error={errors.email?.message} required>
              {(c) => (
                <Input
                  {...c}
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  {...register('email')}
                />
              )}
            </Field>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? t('submitting') : t('submit')}
            </Button>
            <Link href="/login" className="text-center text-sm font-medium text-primary underline">
              {t('backToLogin')}
            </Link>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
