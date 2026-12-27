import { randomUUID } from 'node:crypto';
import type mongoose from 'mongoose';
import type { OutboxDestination, OutboxEventFields } from '@re-crm/shared';
import { computeBackoffMs } from './backoff';

type Collection<T extends mongoose.mongo.Document> = mongoose.mongo.Collection<T>;
type ObjectId = mongoose.mongo.ObjectId;

/** An outbox document as stored in MongoDB. */
export type OutboxDoc = OutboxEventFields & { _id: ObjectId };

/**
 * Delivers one event to an external system. MUST be idempotent: delivery is at-least-once,
 * so pass `event.dedupeKey` to the provider as its idempotency key where supported.
 * Throw `PermanentOutboxError` for failures that retrying cannot fix (bad data, no consent).
 */
export type OutboxHandler = (event: OutboxDoc) => Promise<void>;

/** Do not retry: mark the event failed immediately. */
export class PermanentOutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentOutboxError';
  }
}

/**
 * The other side asked us to wait (rate limit). Tried again after `retryAfterMs`, and it does not
 * use up an attempt: a long rate limit must not turn into a lost event.
 */
export class RetryLaterOutboxError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number,
  ) {
    super(message);
    this.name = 'RetryLaterOutboxError';
  }
}

export interface OutboxLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface OutboxConsumerOptions {
  collection: Collection<OutboxDoc>;
  log: OutboxLogger;
  workerId?: string;
  pollIntervalMs?: number;
  lockMs?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  /** Fail a handler that runs longer than this (default 90% of lockMs) so the lock cannot expire under it. */
  handlerTimeoutMs?: number;
  now?: () => Date;
  random?: () => number;
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE = /\+?\d[\d\s().-]{6,}\d/g;

/** Short, PII-free description of an error for the `lastError` column. */
export function describeError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : 'UnknownError';
  return raw.replace(EMAIL, '[email]').replace(PHONE, '[number]').slice(0, 300);
}

/**
 * Worker-side outbox consumer (skeleton).
 *  - atomically CLAIMS one due event at a time (findOneAndUpdate), so several workers never process the same event
 *  - reclaims events whose lock expired (worker crashed mid-delivery)
 *  - on failure schedules a retry with exponential backoff + jitter; after `maxAttempts` marks it `failed`
 *  - only claims destinations that have a registered handler
 * Real handlers (Meta CAPI, WhatsApp, email) are registered in later steps and must check consent first.
 */
export class OutboxConsumer {
  private readonly handlers = new Map<OutboxDestination, OutboxHandler>();
  private readonly workerId: string;
  private readonly opts: Required<Omit<OutboxConsumerOptions, 'collection' | 'log' | 'workerId'>>;
  private readonly col: Collection<OutboxDoc>;
  private readonly log: OutboxLogger;
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;

  constructor(options: OutboxConsumerOptions) {
    this.col = options.collection;
    this.log = options.log;
    this.workerId = options.workerId ?? `worker-${randomUUID()}`;
    const lockMs = options.lockMs ?? 60_000;
    this.opts = {
      pollIntervalMs: options.pollIntervalMs ?? 1000,
      lockMs,
      backoffBaseMs: options.backoffBaseMs ?? 5000,
      backoffCapMs: options.backoffCapMs ?? 3_600_000,
      handlerTimeoutMs: options.handlerTimeoutMs ?? Math.floor(lockMs * 0.9),
      now: options.now ?? (() => new Date()),
      random: options.random ?? Math.random,
    };
  }

  register(destination: OutboxDestination, handler: OutboxHandler): this {
    this.handlers.set(destination, handler);
    return this;
  }

  get handledDestinations(): OutboxDestination[] {
    return [...this.handlers.keys()];
  }

  /** Atomically take the oldest due event (pending, or processing with an expired lock). */
  async claim(): Promise<OutboxDoc | null> {
    const destinations = this.handledDestinations;
    if (destinations.length === 0) return null;
    const now = this.opts.now();
    return this.col.findOneAndUpdate(
      {
        destination: { $in: destinations },
        $or: [
          { status: 'pending', nextAttemptAt: { $lte: now } },
          { status: 'processing', lockedUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'processing',
          lockedUntil: new Date(now.getTime() + this.opts.lockMs),
          lockedBy: this.workerId,
          updatedAt: now,
        },
        $inc: { attempts: 1 },
      },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    );
  }

  /** Claim and process one event. Returns false when there was nothing to do. */
  async processNext(): Promise<boolean> {
    const event = await this.claim();
    if (!event) return false;
    const handler = this.handlers.get(event.destination);
    if (!handler) return true; // cannot happen (claim filters), defensive

    if (event.attempts > event.maxAttempts) {
      // Repeated crashes/lock expiries burned the attempts without a recorded failure.
      await this.fail(event, 'MaxAttemptsExceeded: delivery kept crashing or timing out');
      return true;
    }

    try {
      await this.withTimeout(handler(event));
      await this.complete(event);
    } catch (err) {
      await this.handleFailure(event, err);
    }
    return true;
  }

  /** Process until no event is due (or `max` reached). Handy for tests and one-shot runs. */
  async drain(max = 1000): Promise<number> {
    let n = 0;
    while (n < max && (await this.processNext())) n++;
    return n;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.loop = undefined;
  }

  private async run(): Promise<void> {
    while (this.running) {
      let processed = false;
      try {
        processed = await this.processNext();
      } catch (err) {
        this.log.error(
          { errorName: err instanceof Error ? err.name : 'unknown' },
          'outbox loop error',
        );
      }
      if (!processed && this.running) await this.sleep(this.opts.pollIntervalMs);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }

  private async withTimeout(work: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`HandlerTimeout after ${this.opts.handlerTimeoutMs}ms`)),
            this.opts.handlerTimeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private ownLock(event: OutboxDoc) {
    return { _id: event._id, status: 'processing' as const, lockedBy: this.workerId };
  }

  private async complete(event: OutboxDoc): Promise<void> {
    const now = this.opts.now();
    const res = await this.col.updateOne(this.ownLock(event), {
      $set: {
        status: 'done',
        processedAt: now,
        lockedUntil: null,
        lockedBy: null,
        lastError: null,
        updatedAt: now,
      },
    });
    if (res.matchedCount === 0) {
      this.log.warn(
        { eventId: String(event._id) },
        'outbox lock lost before completion (will be re-delivered)',
      );
    }
  }

  private async handleFailure(event: OutboxDoc, err: unknown): Promise<void> {
    const message = describeError(err);
    const waitMs = err instanceof RetryLaterOutboxError ? err.retryAfterMs : null;
    const permanent =
      err instanceof PermanentOutboxError ||
      (waitMs === null && event.attempts >= event.maxAttempts);
    if (permanent) return this.fail(event, message);

    const now = this.opts.now();
    const backoff = computeBackoffMs(event.attempts, {
      baseMs: this.opts.backoffBaseMs,
      capMs: this.opts.backoffCapMs,
      random: this.opts.random,
    });
    const delay = Math.max(backoff, waitMs ?? 0);
    await this.col.updateOne(this.ownLock(event), {
      $set: {
        status: 'pending',
        nextAttemptAt: new Date(now.getTime() + delay),
        lockedUntil: null,
        lockedBy: null,
        lastError: message,
        updatedAt: now,
      },
      ...(waitMs === null ? {} : { $inc: { attempts: -1 } }),
    });
    this.log.warn(
      {
        eventId: String(event._id),
        destination: event.destination,
        attempt: event.attempts,
        retryInMs: delay,
      },
      'outbox delivery failed, will retry',
    );
  }

  private async fail(event: OutboxDoc, message: string): Promise<void> {
    const now = this.opts.now();
    await this.col.updateOne(
      { _id: event._id, status: 'processing', lockedBy: this.workerId },
      {
        $set: {
          status: 'failed',
          lockedUntil: null,
          lockedBy: null,
          lastError: message,
          updatedAt: now,
        },
      },
    );
    this.log.error(
      { eventId: String(event._id), destination: event.destination, attempts: event.attempts },
      'outbox event failed permanently',
    );
  }
}
