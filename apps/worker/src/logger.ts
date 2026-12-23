import pino from 'pino';
import { REDACT_PATHS } from '@re-crm/shared';

export function createLogger(level: string) {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } });
}
