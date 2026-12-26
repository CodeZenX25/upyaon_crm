import { getTranslations } from 'next-intl/server';
import { ForgotPasswordForm } from '../../../features/auth/forgot-password-form';

export async function generateMetadata() {
  const t = await getTranslations('auth.forgot');
  return { title: t('title') };
}

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
