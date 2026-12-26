import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { LoginForm } from '../../../features/auth/login-form';

export async function generateMetadata() {
  const t = await getTranslations('auth.login');
  return { title: t('title') };
}

export default function LoginPage() {
  // useSearchParams (the ?next= destination) needs a Suspense boundary.
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
