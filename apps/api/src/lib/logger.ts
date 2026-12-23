import pino from 'pino';
import { REDACT_PATHS } from '@re-crm/shared';

export { REDACT_PATHS };

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
});
