import { META_JOB_ERRORS } from '@re-crm/shared';
import type { MetaJobError } from '@re-crm/shared';

/** A lead job that failed for a reason of our own (not a Graph API answer). */
export class MetaLeadJobError extends Error {
  constructor(
    readonly code: MetaJobError,
    /** True when trying again cannot help until a person changes something. */
    readonly permanent = false,
  ) {
    super(code);
    this.name = 'MetaLeadJobError';
  }
}

/** The stable code inside an outbox job's `lastError`. */
export function jobErrorOf(lastError: string | null): MetaJobError {
  const text = lastError ?? '';
  if (/Timeout|MaxAttemptsExceeded/.test(text)) return 'TIMEOUT';
  return META_JOB_ERRORS.find((c) => text.includes(c)) ?? 'OTHER';
}
