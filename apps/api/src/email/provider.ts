import { getConfig } from '../config';
import { logger } from '../lib/logger';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Transport contract. Add SES/SendGrid/etc. by implementing it and calling `setEmailProvider`. */
export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

/**
 * Development adapter: prints the email to the server console (so you can copy the reset/invite
 * link). It refuses to run in production because those emails contain live secrets.
 */
export class ConsoleEmailProvider implements EmailProvider {
  async send(message: EmailMessage): Promise<void> {
    if (getConfig().NODE_ENV === 'production')
      throw new Error('ConsoleEmailProvider must not be used in production: configure a provider');
    const masked = message.to.replace(/^(.).*(@.*)$/, '$1***$2');
    process.stdout.write(
      `\n--- [dev email] to: ${masked}\n--- subject: ${message.subject}\n${message.text}\n---\n`,
    );
  }
}

/** Test adapter: keeps messages in memory so tests can read the link. */
export class MemoryEmailProvider implements EmailProvider {
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }
}

let provider: EmailProvider | undefined;
export function getEmailProvider(): EmailProvider {
  provider ??= new ConsoleEmailProvider();
  return provider;
}
export function setEmailProvider(p: EmailProvider | undefined): void {
  provider = p;
}

/** Never throws: callers (forgot-password) must not reveal whether an address exists. */
export async function sendEmailSafely(message: EmailMessage): Promise<boolean> {
  try {
    await getEmailProvider().send(message);
    return true;
  } catch (err) {
    logger.error({ errorName: err instanceof Error ? err.name : 'unknown' }, 'email send failed');
    return false;
  }
}
