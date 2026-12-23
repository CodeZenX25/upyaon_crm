import pino from 'pino';
import type { Logger } from 'pino';
import { REDACT_PATHS } from '@re-crm/shared';

export { REDACT_PATHS };
export type { Logger };

type Sink = (line: string) => void;
const stdoutSink: Sink = (line) => void process.stdout.write(line);
let sink: Sink = stdoutSink;
/** Tests redirect log output here to assert that nothing sensitive is ever written. */
export function setLogSink(fn: Sink | undefined): void {
  sink = fn ?? stdoutSink;
}

/** Root logger. Tokens, passwords, phones and emails are redacted (see REDACT_PATHS). */
export const logger: Logger = pino(
  {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  },
  { write: (line: string) => sink(line) },
);

/** Child logger that stamps every line with the request id. */
export function requestLogger(requestId: string, bindings: Record<string, unknown> = {}): Logger {
  return logger.child({ requestId, ...bindings });
}

/**
 * PII-safe description of an error for logs. Error MESSAGES can contain user data (a duplicate-key
 * message includes the duplicated email), so log the name, code and stack frames only.
 */
export function safeErrorFields(err: unknown): {
  errorName: string;
  errorCode?: string;
  frames?: string[];
} {
  if (!(err instanceof Error)) return { errorName: 'NonError' };
  const code = (err as { code?: unknown }).code;
  return {
    errorName: err.name,
    ...(typeof code === 'string' || typeof code === 'number' ? { errorCode: String(code) } : {}),
    // stack line 0 is "Name: message": drop it, keep the frames
    frames: err.stack
      ?.split('\n')
      .slice(1, 9)
      .map((l) => l.trim()),
  };
}
