import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { ConfigError, ERROR_CODES, fail } from '@re-crm/shared';
import type { ApiResponse } from '@re-crm/shared';
import { AppError, BadRequestError, ConflictError, InternalError, ValidationError } from './errors';

export interface MappedError {
  appError: AppError;
  /** True when the original error was unexpected (log it with the stack). */
  unexpected: boolean;
}

function isDuplicateKey(
  err: unknown,
): err is { code: number; keyPattern?: Record<string, unknown> } {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 11000 &&
    (err as { name?: unknown }).name?.toString().startsWith('Mongo') === true
  );
}

/**
 * Turn anything thrown into an AppError. Messages and details never contain
 * user-supplied values (they could be phone numbers or emails).
 */
export function toAppError(err: unknown): MappedError {
  if (err instanceof AppError) return { appError: err, unexpected: err.status >= 500 };

  if (err instanceof ZodError) {
    return {
      unexpected: false,
      appError: new ValidationError('Validation failed', {
        cause: err,
        details: err.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          code: i.code,
          message: i.message,
        })),
      }),
    };
  }

  if (err instanceof mongoose.Error.ValidationError) {
    return {
      unexpected: false,
      appError: new ValidationError('Validation failed', {
        cause: err,
        details: Object.entries(err.errors).map(([path, e]) => ({
          path,
          code: (e as { kind?: string }).kind ?? 'invalid',
        })),
      }),
    };
  }

  if (err instanceof mongoose.Error.VersionError) {
    return {
      unexpected: false,
      appError: new ConflictError('The record was changed by someone else. Reload and retry.', {
        code: ERROR_CODES.VERSION_CONFLICT,
        cause: err,
      }),
    };
  }

  if (err instanceof mongoose.Error.CastError) {
    return {
      unexpected: false,
      appError: new BadRequestError(`Invalid value for "${err.path}"`, { cause: err }),
    };
  }

  if (isDuplicateKey(err)) {
    return {
      unexpected: false,
      appError: new ConflictError('A record with the same unique value already exists', {
        code: ERROR_CODES.DUPLICATE_KEY,
        cause: err,
        details: { fields: Object.keys(err.keyPattern ?? {}) },
      }),
    };
  }

  if (err instanceof ConfigError) {
    return {
      unexpected: true,
      appError: new InternalError('Server misconfiguration', { cause: err }),
    };
  }

  return { unexpected: true, appError: new InternalError('Something went wrong', { cause: err }) };
}

export function errorToBody(appError: AppError): ApiResponse<never> {
  return fail(appError.code, appError.message, appError.details);
}
