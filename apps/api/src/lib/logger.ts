import pino from 'pino';
import type { Logger } from 'pino';
import { REDACT_PATHS } from '@re-crm/shared';

export { REDACT_PATHS };
export type { Logger };

/** Root logger. Tokens, passwords, phones and emails are redacted (see REDACT_PATHS). */
export const logger: Logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
});

/** Child logger that stamps every line with the request id. */
export function requestLogger(requestId: string, bindings: Record<string, unknown> = {}): Logger {
  return logger.child({ requestId, ...bindings });
}
