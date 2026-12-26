import { getTranslations } from 'next-intl/server';
import { ResetPasswordForm } from '../../../features/auth/reset-password-form';

export async function generateMetadata() {
  const t = await getTranslations('auth.reset');
  return { title: t('title') };
}

export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
