import { createHash } from 'node:crypto';
import { ERROR_CODES } from '@re-crm/shared';
import { IdempotencyKeyModel } from '../models/idempotency-key.model';
import { connectDb } from './db';
import { BadRequestError, ConflictError, ValidationError } from './errors';

export interface IdempotentResponse<T> {
  status: number;
  data: T;
}

export interface IdempotencyOptions {
  /** Namespace, e.g. "meta-leadgen-webhook". Keys are unique per scope. */
  scope: string;
  /** Caller-supplied unique id for this logical request (Idempotency-Key header, provider event id). */
  key: string;
  /** Hash of the request body: reusing a key with a different body is an error. */
  requestHash: string;
  ttlMs?: number; // how long a completed result is remembered (default 24h)
  lockMs?: number; // how long one worker may hold the key before it is considered crashed (30s)
  waitMs?: number; // how long a duplicate waits for the first request to finish (3s)
  pollMs?: number;
}

export interface IdempotentResult<T> extends IdempotentResponse<T> {
  /** True if this is a stored result, i.e. `fn` was NOT executed for this call. */
  replayed: boolean;
}

export const hashRequest = (raw: string): string => createHash('sha256').update(raw).digest('hex');

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

/** Read and validate the `Idempotency-Key` header (400 if missing/malformed). */
export function getIdempotencyKey(req: Request, header = 'idempotency-key'): string {
  const key = req.headers.get(header);
  if (!key || !KEY_PATTERN.test(key)) {
    throw new BadRequestError(
      `A valid ${header} header is required (8-128 chars: A-Z a-z 0-9 . _ : -)`,
    );
  }
  return key;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isDuplicateKey = (e: unknown): boolean => (e as { code?: unknown })?.code === 11000;

/**
 * Run `fn` at most once per (scope, key), even for concurrent duplicate requests.
 *  - first caller: runs `fn`, stores the result
 *  - duplicate while running: waits up to `waitMs`, then returns the stored result (or 409)
 *  - duplicate after completion: returns the stored result without running `fn`
 *  - same key, different body: 422
 *  - `fn` throws: the key is released so the provider's retry can run again
 *  - crashed first caller: after `lockMs` another request takes over
 * Delivery is at-least-once in one corner case (crash after `fn` finished but before the
 * result was stored): make side effects themselves idempotent (e.g. upsert by external id).
 */
export async function runIdempotent<T>(
  opts: IdempotencyOptions,
  fn: () => Promise<IdempotentResponse<T>>,
): Promise<IdempotentResult<T>> {
  await connectDb();
  await IdempotencyKeyModel.init(); // make sure the unique index exists before relying on it
  const { scope, key, requestHash } = opts;
  const ttlMs = opts.ttlMs ?? 24 * 60 * 60 * 1000;
  const lockMs = opts.lockMs ?? 30_000;
  const deadline = Date.now() + (opts.waitMs ?? 3000);
  const pollMs = opts.pollMs ?? 50;

  const execute = async (): Promise<IdempotentResult<T>> => {
    try {
      const result = await fn();
      await IdempotencyKeyModel.updateOne(
        { scope, key },
        {
          $set: {
            status: 'completed',
            response: { status: result.status, data: result.data },
            expiresAt: new Date(Date.now() + ttlMs),
          },
        },
      );
      return { ...result, replayed: false };
    } catch (err) {
      await IdempotencyKeyModel.deleteOne({ scope, key, status: 'processing' });
      throw err;
    }
  };

  for (;;) {
    let acquired = false;
    try {
      await IdempotencyKeyModel.create({
        scope,
        key,
        requestHash,
        status: 'processing',
        lockedUntil: new Date(Date.now() + lockMs),
        expiresAt: new Date(Date.now() + ttlMs),
      });
      acquired = true;
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
    // Run fn OUTSIDE the try above so a duplicate-key error thrown by fn is not mistaken for a lost race.
    if (acquired) return execute();

    const existing = await IdempotencyKeyModel.findOne({ scope, key }).lean();
    if (!existing) continue; // released between our insert and read: try again

    if (existing.requestHash !== requestHash) {
      throw new ValidationError('This idempotency key was already used with a different request', {
        code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      });
    }
    if (existing.status === 'completed' && existing.response?.status !== undefined) {
      return {
        status: existing.response.status,
        data: existing.response.data as T,
        replayed: true,
      };
    }
    if (existing.lockedUntil.getTime() <= Date.now()) {
      // The first caller crashed or is too slow: take over atomically (only one taker wins).
      const taken = await IdempotencyKeyModel.findOneAndUpdate(
        { scope, key, status: 'processing', lockedUntil: { $lte: new Date() } },
        { $set: { lockedUntil: new Date(Date.now() + lockMs) } },
      );
      if (taken) return execute();
      continue;
    }
    if (Date.now() >= deadline) {
      throw new ConflictError('The same request is still being processed', {
        code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
        headers: { 'Retry-After': '2' },
      });
    }
    await sleep(pollMs);
  }
}
