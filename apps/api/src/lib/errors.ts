import { ERROR_CODES } from '@re-crm/shared';

export interface AppErrorOptions {
  code?: string;
  details?: unknown;
  cause?: unknown;
  headers?: Record<string, string>;
}

/** Base class for every error the API deliberately returns to a client. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly headers: Record<string, string>;

  constructor(status: number, message: string, code: string, opts: AppErrorOptions = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.details = opts.details;
    this.headers = opts.headers ?? {};
  }
}

type Opts = Omit<AppErrorOptions, 'code'> & { code?: string };

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', opts: Opts = {}) {
    super(400, message, opts.code ?? ERROR_CODES.BAD_REQUEST, opts);
  }
}
export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', opts: Opts = {}) {
    super(401, message, opts.code ?? ERROR_CODES.UNAUTHORIZED, opts);
  }
}
export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do this', opts: Opts = {}) {
    super(403, message, opts.code ?? ERROR_CODES.FORBIDDEN, opts);
  }
}
export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', opts: Opts = {}) {
    super(404, message, opts.code ?? ERROR_CODES.NOT_FOUND, opts);
  }
}
export class ConflictError extends AppError {
  constructor(message = 'Conflict with the current state', opts: Opts = {}) {
    super(409, message, opts.code ?? ERROR_CODES.CONFLICT, opts);
  }
}
export class ValidationError extends AppError {
  constructor(message = 'Validation failed', opts: Opts = {}) {
    super(422, message, opts.code ?? ERROR_CODES.VALIDATION_FAILED, opts);
  }
}
export class TooManyRequestsError extends AppError {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number, message = 'Too many requests', opts: Opts = {}) {
    const retry = Math.max(1, Math.ceil(retryAfterSeconds));
    super(429, message, opts.code ?? ERROR_CODES.RATE_LIMITED, {
      ...opts,
      headers: { 'Retry-After': String(retry), ...opts.headers },
    });
    this.retryAfterSeconds = retry;
  }
}
export class InternalError extends AppError {
  constructor(message = 'Something went wrong', opts: Opts = {}) {
    super(500, message, opts.code ?? ERROR_CODES.INTERNAL_ERROR, opts);
  }
}
export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable', opts: Opts = {}) {
    super(503, message, opts.code ?? ERROR_CODES.SERVICE_UNAVAILABLE, opts);
  }
}
