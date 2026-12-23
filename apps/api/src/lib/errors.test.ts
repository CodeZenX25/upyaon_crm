import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, ERROR_CODES } from '@re-crm/shared';
import { errorToBody, toAppError } from './error-mapper';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
} from './errors';

const table: Array<[string, new () => AppError, number, string]> = [
  ['BadRequestError', BadRequestError, 400, ERROR_CODES.BAD_REQUEST],
  ['UnauthorizedError', UnauthorizedError, 401, ERROR_CODES.UNAUTHORIZED],
  ['ForbiddenError', ForbiddenError, 403, ERROR_CODES.FORBIDDEN],
  ['NotFoundError', NotFoundError, 404, ERROR_CODES.NOT_FOUND],
  ['ConflictError', ConflictError, 409, ERROR_CODES.CONFLICT],
  ['ValidationError', ValidationError, 422, ERROR_CODES.VALIDATION_FAILED],
  ['InternalError', InternalError, 500, ERROR_CODES.INTERNAL_ERROR],
  ['ServiceUnavailableError', ServiceUnavailableError, 503, ERROR_CODES.SERVICE_UNAVAILABLE],
];

describe('AppError hierarchy', () => {
  it.each(table)('%s maps to status %i and code %s', (name, Cls, status, code) => {
    const err = new Cls();
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe(name);
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
    const mapped = toAppError(err);
    expect(mapped.appError).toBe(err);
    expect(mapped.unexpected).toBe(status >= 500);
    expect(errorToBody(err)).toMatchObject({ success: false, data: null, error: { code } });
  });

  it('allows a custom code, message and details', () => {
    const err = new ConflictError('nope', { code: 'MY_CODE', details: { a: 1 } });
    expect(err.code).toBe('MY_CODE');
    expect(errorToBody(err).error).toEqual({ code: 'MY_CODE', message: 'nope', details: { a: 1 } });
  });

  it('TooManyRequestsError (429) carries a Retry-After header, rounded up and at least 1', () => {
    const err = new TooManyRequestsError(2.2);
    expect(err.status).toBe(429);
    expect(err.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(err.headers['Retry-After']).toBe('3');
    expect(new TooManyRequestsError(0).headers['Retry-After']).toBe('1');
  });
});

describe('toAppError mapping of third-party errors', () => {
  it('ZodError -> 422 with field paths and no submitted values', () => {
    const result = z.object({ phone: z.string().min(20) }).safeParse({ phone: '+8801700000000' });
    if (result.success) throw new Error('expected failure');
    const { appError, unexpected } = toAppError(result.error);
    expect(appError.status).toBe(422);
    expect(appError.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(unexpected).toBe(false);
    expect(appError.details).toEqual([expect.objectContaining({ path: 'phone' })]);
    expect(JSON.stringify(errorToBody(appError))).not.toContain('+8801700000000');
  });

  it('mongoose ValidationError -> 422 listing paths and kinds only', () => {
    const err = new mongoose.Error.ValidationError();
    err.addError(
      'email',
      new mongoose.Error.ValidatorError({
        path: 'email',
        value: 'a@b.com',
        message: 'bad a@b.com',
        type: 'regexp',
      }),
    );
    const { appError } = toAppError(err);
    expect(appError.status).toBe(422);
    expect(appError.details).toEqual([{ path: 'email', code: 'regexp' }]);
    expect(JSON.stringify(appError.details)).not.toContain('a@b.com');
  });

  it('mongoose VersionError -> 409 VERSION_CONFLICT', () => {
    // A real VersionError is produced in base-schema.test.ts; here we only need the type.
    const err = Object.create(mongoose.Error.VersionError.prototype) as Error;
    const { appError } = toAppError(err);
    expect(appError.status).toBe(409);
    expect(appError.code).toBe(ERROR_CODES.VERSION_CONFLICT);
  });

  it('mongoose CastError -> 400 without echoing the value', () => {
    const err = new mongoose.Error.CastError('ObjectId', 'secret-value', 'leadId');
    const { appError } = toAppError(err);
    expect(appError.status).toBe(400);
    expect(appError.message).toContain('leadId');
    expect(appError.message).not.toContain('secret-value');
  });

  it('MongoServerError duplicate key (11000) -> 409 DUPLICATE_KEY with field names only', () => {
    const err = Object.assign(new Error('E11000 dup key {email: "a@b.com"}'), {
      name: 'MongoServerError',
      code: 11000,
      keyPattern: { email: 1 },
      keyValue: { email: 'a@b.com' },
    });
    const { appError } = toAppError(err);
    expect(appError.status).toBe(409);
    expect(appError.code).toBe(ERROR_CODES.DUPLICATE_KEY);
    expect(appError.details).toEqual({ fields: ['email'] });
    expect(JSON.stringify(errorToBody(appError))).not.toContain('a@b.com');
  });

  it('ConfigError -> 500 generic message', () => {
    const { appError, unexpected } = toAppError(new ConfigError('api', ['MONGODB_URI: required']));
    expect(appError.status).toBe(500);
    expect(unexpected).toBe(true);
    expect(appError.message).not.toContain('MONGODB_URI');
  });

  it('unknown errors -> 500 and never leak their message', () => {
    const { appError, unexpected } = toAppError(new Error('password=hunter2 in connection string'));
    expect(appError.status).toBe(500);
    expect(appError.code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(unexpected).toBe(true);
    expect(JSON.stringify(errorToBody(appError))).not.toContain('hunter2');
    expect(toAppError('a string was thrown').appError.status).toBe(500);
    expect(toAppError(null).appError.status).toBe(500);
  });
});
