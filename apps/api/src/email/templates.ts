import { INVITE_TOKEN_TTL_HOURS, RESET_TOKEN_TTL_MINUTES } from '@re-crm/shared';
import { getConfig } from '../config';
import type { EmailMessage } from './provider';

/** The token travels in the URL fragment: browsers never send fragments to servers or Referer. */
function link(path: string, token: string): string {
  return `${getConfig().APP_URL.replace(/\/$/, '')}${path}#token=${encodeURIComponent(token)}`;
}

export function resetPasswordEmail(to: string, token: string): EmailMessage {
  return {
    to,
    subject: 'Reset your password',
    text: `Use this link to choose a new password (valid for ${RESET_TOKEN_TTL_MINUTES} minutes, single use):\n${link('/reset-password', token)}\n\nIf you did not ask for this, ignore this email.`,
  };
}

export function inviteEmail(to: string, name: string, token: string): EmailMessage {
  return {
    to,
    subject: 'You have been invited to RE-CRM',
    text: `Hi ${name},\nSet your password to activate your account (valid for ${INVITE_TOKEN_TTL_HOURS} hours, single use):\n${link('/reset-password', token)}`,
  };
}
