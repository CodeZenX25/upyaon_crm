import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeTestDb, makeEvent, openTestDb } from '../test/db';
import { OutboxConsumer, PermanentOutboxError, describeError } from './consumer';
import type { OutboxDoc, OutboxLogger } from './consumer';

type Col = Awaited<ReturnType<typeof openTestDb>>;
let col: Col;

const silent: OutboxLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  col = await openTestDb();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await col.deleteMany({});
});

const consumer = (over: Partial<ConstructorParameters<typeof OutboxConsumer>[0]> = {}) =>
  new OutboxConsumer({
    collection: col,
    log: silent,
    backoffBaseMs: 1000,
    random: () => 0,
    ...over,
  });

const insert = async (over: Parameters<typeof makeEvent>[0] = {}) => {
  const doc = makeEvent(over);
  const { insertedId } = await col.insertOne(doc as OutboxDoc);
  return insertedId;
};

describe('OutboxConsumer: delivery', () => {
  it('delivers a due event, marks it done and releases the lock', async () => {
    const id = await insert();
    const seen: OutboxDoc[] = [];
    const c = consumer().register('meta_capi', async (e) => void seen.push(e));
    expect(await c.processNext()).toBe(true);
    expect(await c.processNext()).toBe(false);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ attempts: 1, status: 'processing' }); // handler sees the claimed doc
    const row = await col.findOne({ _id: id });
    expect(row).toMatchObject({
      status: 'done',
      attempts: 1,
      lockedBy: null,
      lockedUntil: null,
      lastError: null,
    });
    expect(row?.processedAt).toBeInstanceOf(Date);
  });

  it('only claims destinations that have a handler (others are left untouched)', async () => {
    const mine = await insert({ destination: 'meta_capi' });
    const other = await insert({ destination: 'whatsapp' });
    await consumer()
      .register('meta_capi', async () => undefined)
      .drain();
    expect((await col.findOne({ _id: mine }))?.status).toBe('done');
    expect((await col.findOne({ _id: other }))?.status).toBe('pending');
    expect(await consumer().processNext()).toBe(false); // no handlers at all
  });

  it('skips events scheduled in the future and processes oldest first', async () => {
    const future = await insert({ nextAttemptAt: new Date(Date.now() + 60_000) });
    const older = await insert({ nextAttemptAt: new Date(Date.now() - 5000) });
    const newer = await insert({ nextAttemptAt: new Date(Date.now() - 1000) });
    const order: string[] = [];
    const c = consumer().register('meta_capi', async (e) => void order.push(String(e._id)));
    await c.drain();
    expect(order).toEqual([String(older), String(newer)]);
    expect((await col.findOne({ _id: future }))?.status).toBe('pending');
  });
});

describe('OutboxConsumer: retries with backoff', () => {
  it('failure -> pending with a later nextAttemptAt, attempts counted, PII-free lastError', async () => {
    const id = await insert();
    const c = consumer().register('meta_capi', async () => {
      throw new Error('rejected for rahim@example.com phone +8801712345678');
    });
    const before = Date.now();
    await c.processNext();
    const row = await col.findOne({ _id: id });
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      lockedBy: null,
      lockedUntil: null,
    });
    expect(row?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 500); // base/2 with random=0
    expect(row?.lastError).toContain('[email]');
    expect(row?.lastError).toContain('[number]');
    expect(row?.lastError).not.toContain('rahim@example.com');
    expect(row?.lastError).not.toContain('8801712345678');
    expect(await c.processNext()).toBe(false); // not due yet
  });

  it('delay doubles with each attempt', async () => {
    const id = await insert({ maxAttempts: 5 });
    let now = new Date();
    const c = consumer({ now: () => now }).register('meta_capi', async () => {
      throw new Error('down');
    });
    const delays: number[] = [];
    for (let i = 0; i < 3; i++) {
      await c.processNext();
      const row = await col.findOne({ _id: id });
      delays.push((row?.nextAttemptAt.getTime() ?? 0) - now.getTime());
      now = new Date(now.getTime() + 10 * 60_000); // jump past the retry time
    }
    expect(delays).toEqual([500, 1000, 2000]);
  });

  it('marks the event failed after maxAttempts and never retries it again', async () => {
    const id = await insert({ maxAttempts: 3 });
    let now = new Date();
    const calls = vi.fn(async () => {
      throw new Error('still down');
    });
    const c = consumer({ now: () => now }).register('meta_capi', calls);
    for (let i = 0; i < 6; i++) {
      await c.processNext();
      now = new Date(now.getTime() + 24 * 3_600_000);
    }
    expect(calls).toHaveBeenCalledTimes(3);
    expect(await col.findOne({ _id: id })).toMatchObject({
      status: 'failed',
      attempts: 3,
      lockedBy: null,
    });
  });

  it('PermanentOutboxError fails immediately without retries', async () => {
    const id = await insert({ maxAttempts: 8 });
    const c = consumer().register('meta_capi', async () => {
      throw new PermanentOutboxError('no consent for this lead');
    });
    await c.processNext();
    expect(await col.findOne({ _id: id })).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'PermanentOutboxError: no consent for this lead',
    });
  });

  it('a handler that hangs is timed out and retried', async () => {
    const id = await insert();
    const c = consumer({ handlerTimeoutMs: 50 }).register(
      'meta_capi',
      () => new Promise(() => undefined),
    );
    await c.processNext();
    const row = await col.findOne({ _id: id });
    expect(row?.status).toBe('pending');
    expect(row?.lastError).toContain('HandlerTimeout');
  });

  it('fails events whose attempts were burned by crashes (attempts > maxAttempts)', async () => {
    const id = await insert({
      attempts: 3,
      maxAttempts: 3,
      status: 'processing',
      lockedUntil: new Date(Date.now() - 1000),
      lockedBy: 'dead-worker',
    });
    const handler = vi.fn(async () => undefined);
    await consumer().register('meta_capi', handler).processNext();
    expect(handler).not.toHaveBeenCalled();
    expect(await col.findOne({ _id: id })).toMatchObject({ status: 'failed' });
  });
});

describe('OutboxConsumer: crash recovery and concurrency', () => {
  it('reclaims an event whose lock expired, but not one that is still locked', async () => {
    const stale = await insert({
      status: 'processing',
      attempts: 1,
      lockedUntil: new Date(Date.now() - 1000),
      lockedBy: 'dead-worker',
    });
    const live = await insert({
      status: 'processing',
      attempts: 1,
      lockedUntil: new Date(Date.now() + 60_000),
      lockedBy: 'busy-worker',
    });
    await consumer()
      .register('meta_capi', async () => undefined)
      .drain();
    expect(await col.findOne({ _id: stale })).toMatchObject({ status: 'done', attempts: 2 });
    expect(await col.findOne({ _id: live })).toMatchObject({
      status: 'processing',
      lockedBy: 'busy-worker',
    });
  });

  it('two competing consumers deliver every event exactly once', async () => {
    const ids = await Promise.all(Array.from({ length: 30 }, () => insert()));
    const delivered: string[] = [];
    const handler = async (e: OutboxDoc) => {
      await sleep(5);
      delivered.push(String(e._id));
    };
    const a = consumer({ workerId: 'A' }).register('meta_capi', handler);
    const b = consumer({ workerId: 'B' }).register('meta_capi', handler);
    const [na, nb] = await Promise.all([a.drain(), b.drain()]);
    expect(na + nb).toBe(30);
    expect(delivered).toHaveLength(30);
    expect(new Set(delivered).size).toBe(30);
    expect(await col.countDocuments({ _id: { $in: ids }, status: 'done' })).toBe(30);
  });

  it("does not overwrite another worker's claim if its lock was lost", async () => {
    const id = await insert();
    const c = consumer({ workerId: 'slow' }).register('meta_capi', async () => {
      // Simulate the lock expiring and another worker taking over while we were busy.
      await col.updateOne({ _id: id }, { $set: { lockedBy: 'other-worker' } });
    });
    await c.processNext();
    expect(await col.findOne({ _id: id })).toMatchObject({
      status: 'processing',
      lockedBy: 'other-worker',
    });
  });
});

describe('OutboxConsumer: polling loop', () => {
  it('start() picks up new events and stop() ends the loop cleanly', async () => {
    const delivered: string[] = [];
    const c = consumer({ pollIntervalMs: 20 }).register(
      'meta_capi',
      async (e) => void delivered.push(String(e._id)),
    );
    c.start();
    c.start(); // idempotent
    const id = await insert();
    for (let i = 0; i < 100 && delivered.length === 0; i++) await sleep(20);
    expect(delivered).toEqual([String(id)]);
    await c.stop();
    const late = await insert();
    await sleep(100);
    expect((await col.findOne({ _id: late }))?.status).toBe('pending'); // stopped: not processed
  });

  it('survives a claim error and keeps polling', async () => {
    const errors: unknown[] = [];
    const c = consumer({
      pollIntervalMs: 10,
      log: { ...silent, error: (o) => void errors.push(o) },
    }).register('meta_capi', async () => undefined);
    const spy = vi.spyOn(c, 'claim').mockRejectedValueOnce(new Error('mongo blip'));
    c.start();
    await insert();
    for (let i = 0; i < 100 && spy.mock.calls.length < 2; i++) await sleep(20);
    await c.stop();
    expect(errors).toHaveLength(1);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('describeError', () => {
  it('strips emails and phone numbers and truncates', () => {
    expect(describeError(new Error('a@b.co and +880 1700-000000'))).toBe(
      'Error: [email] and [number]',
    );
    expect(describeError('weird')).toBe('UnknownError');
    expect(describeError(new Error('x'.repeat(1000))).length).toBe(300);
  });
});
