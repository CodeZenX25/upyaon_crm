import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIT_LOGS_COLLECTION_NAME, UNITS_COLLECTION_NAME } from '@re-crm/shared';
import { closeTestDb, openTestDb } from '../test/db';
import { HoldExpiryJob, releaseExpiredHolds } from './hold-expiry';
import type { HoldExpiryLogger } from './hold-expiry';

const silent: HoldExpiryLogger = { info: () => undefined, error: () => undefined };
const oid = () => new mongoose.Types.ObjectId();

const units = () => mongoose.connection.collection(UNITS_COLLECTION_NAME);
const audit = () => mongoose.connection.collection(AUDIT_LOGS_COLLECTION_NAME);
const release = (now: Date, batch = 500) =>
  releaseExpiredHolds(
    mongoose.connection.getClient(),
    mongoose.connection.db as mongoose.mongo.Db,
    now,
    batch,
  );

beforeAll(async () => {
  await openTestDb();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([units().deleteMany({}), audit().deleteMany({})]);
});
afterEach(() => {
  vi.useRealTimers();
});

const projectId = oid();
async function unit(over: Record<string, unknown> = {}) {
  const doc = {
    _id: oid(),
    projectId,
    unitNo: `U-${Math.random()}`,
    status: 'AVAILABLE',
    holdBy: null,
    holdUntil: null,
    deletedAt: null,
    ...over,
  };
  await units().insertOne(doc);
  return doc._id;
}
const held = (holdUntil: Date, over: Record<string, unknown> = {}) =>
  unit({ status: 'HELD', holdBy: oid(), holdUntil, ...over });
const row = (id: mongoose.Types.ObjectId) => units().findOne({ _id: id });

describe('releaseExpiredHolds', () => {
  it('releases expired holds only, clears the hold fields and leaves every other unit alone', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const expired = await held(new Date('2026-06-01T11:59:00Z'));
    const active = await held(new Date('2026-06-01T12:30:00Z'));
    const available = await unit();
    const booked = await unit({ status: 'BOOKED' });
    const sold = await unit({ status: 'SOLD' });

    expect(await release(now)).toBe(1);

    expect(await row(expired)).toMatchObject({
      status: 'AVAILABLE',
      holdBy: null,
      holdUntil: null,
    });
    expect(await row(active)).toMatchObject({ status: 'HELD' });
    expect((await row(active))?.holdBy).not.toBeNull();
    expect((await row(available))?.status).toBe('AVAILABLE');
    expect((await row(booked))?.status).toBe('BOOKED');
    expect((await row(sold))?.status).toBe('SOLD');
  });

  it('a hold that expires exactly now is expired; one millisecond later it is not', async () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const exact = await held(now);
    const later = await held(new Date(now.getTime() + 1));
    expect(await release(now)).toBe(1);
    expect((await row(exact))?.status).toBe('AVAILABLE');
    expect((await row(later))?.status).toBe('HELD');
  });

  it('writes one audit row per released unit with who held it (and nothing for the rest)', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const holder = oid();
    const a = await held(new Date('2026-06-01T11:00:00Z'), { holdBy: holder });
    const b = await held(new Date('2026-06-01T11:30:00Z'));
    await held(new Date('2026-06-01T13:00:00Z'));

    await release(now);

    const rows = await audit().find({}).sort({ targetId: 1 }).toArray();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.targetId).sort()).toEqual([String(a), String(b)].sort());
    const forA = rows.find((r) => r.targetId === String(a));
    expect(forA).toMatchObject({
      action: 'unit.hold_expired',
      success: true,
      actorId: null,
      targetType: 'unit',
      metadata: { projectId: String(projectId), heldBy: String(holder) },
    });
    expect(forA?.createdAt).toEqual(now);
  });

  it('is idempotent: a second run finds nothing and does not audit again', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    await held(new Date('2026-06-01T11:00:00Z'));
    expect(await release(now)).toBe(1);
    expect(await release(now)).toBe(0);
    expect(await audit().countDocuments({})).toBe(1);
  });

  it('respects the batch size; the next run continues where the last stopped', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    for (let i = 0; i < 5; i++) await held(new Date('2026-06-01T11:00:00Z'));
    expect(await release(now, 2)).toBe(2);
    expect(await units().countDocuments({ status: 'HELD' })).toBe(3);
    expect(await release(now, 2)).toBe(2);
    expect(await release(now, 2)).toBe(1);
    expect(await units().countDocuments({ status: 'HELD' })).toBe(0);
    expect(await audit().countDocuments({})).toBe(5);
  });

  it('does nothing on an empty collection', async () => {
    expect(await release(new Date())).toBe(0);
  });

  it('two workers running at the same instant release each unit exactly once', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    for (let i = 0; i < 12; i++) await held(new Date('2026-06-01T11:00:00Z'));
    const counts = await Promise.all([release(now), release(now), release(now)]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(12);
    expect(await units().countDocuments({ status: 'HELD' })).toBe(0);
    expect(await audit().countDocuments({})).toBe(12); // never 24
    const targets = (await audit().find({}).toArray()).map((r) => r.targetId);
    expect(new Set(targets).size).toBe(12);
  });

  it('a unit re-held by the API a moment ago (new, future holdUntil) is not released', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const reheld = await held(new Date('2026-06-01T12:45:00Z'));
    expect(await release(now)).toBe(0);
    expect((await row(reheld))?.status).toBe('HELD');
  });

  it('ignores a soft-deleted unit', async () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const gone = await held(new Date('2026-06-01T11:00:00Z'), { deletedAt: new Date() });
    expect(await release(now)).toBe(0);
    expect((await row(gone))?.status).toBe('HELD');
  });
});

describe('HoldExpiryJob (fake timers)', () => {
  const INTERVAL = 60_000;
  const realJob = (log: HoldExpiryLogger = silent) =>
    new HoldExpiryJob({
      release: (now) => release(now),
      intervalMs: INTERVAL,
      log,
    });

  it('runs at start and then on every interval, releasing a hold once its time has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const expiresSoon = await held(new Date('2026-06-01T12:01:30Z')); // 90 s from "now"
    const job = realJob();

    job.start();
    await job.whenIdle(); // the immediate run at start
    expect((await row(expiresSoon))?.status).toBe('HELD');

    await vi.advanceTimersByTimeAsync(INTERVAL); // +60 s: 30 s left
    await job.whenIdle();
    expect((await row(expiresSoon))?.status).toBe('HELD');

    await vi.advanceTimersByTimeAsync(INTERVAL); // +120 s: expired at +90 s, released by this tick
    await job.whenIdle();
    expect(await row(expiresSoon)).toMatchObject({
      status: 'AVAILABLE',
      holdBy: null,
      holdUntil: null,
    });
    expect(await audit().countDocuments({ action: 'unit.hold_expired' })).toBe(1);

    await job.stop();
  });

  it('stop() ends the schedule', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const job = realJob();
    job.start();
    await job.whenIdle();
    await job.stop();

    const late = await held(new Date('2026-06-01T12:00:10Z'));
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    await job.whenIdle();
    expect((await row(late))?.status).toBe('HELD'); // nobody released it
  });

  it('start() twice does not double the schedule', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const releaseFn = vi.fn().mockResolvedValue(0);
    const job = new HoldExpiryJob({ release: releaseFn, intervalMs: INTERVAL, log: silent });
    job.start();
    job.start();
    await job.whenIdle();
    expect(releaseFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    await job.whenIdle();
    expect(releaseFn).toHaveBeenCalledTimes(2);
    await job.stop();
  });

  it('a tick that fires while the previous run is still going is skipped', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    let finish: (n: number) => void = () => undefined;
    const releaseFn = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    const job = new HoldExpiryJob({ release: releaseFn, intervalMs: INTERVAL, log: silent });
    job.start();
    await vi.advanceTimersByTimeAsync(INTERVAL * 3); // three ticks while the first run hangs
    expect(releaseFn).toHaveBeenCalledTimes(1);
    finish(0);
    await job.whenIdle();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(releaseFn).toHaveBeenCalledTimes(2); // next tick runs normally
    finish(0);
    await job.stop();
  });

  it('a failing run is logged without details and the job keeps going', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const log = { info: vi.fn(), error: vi.fn() };
    const releaseFn = vi
      .fn<(now: Date) => Promise<number>>()
      .mockRejectedValueOnce(new Error('secret mongodb://user:pass@host exploded'))
      .mockResolvedValueOnce(3);
    const job = new HoldExpiryJob({ release: releaseFn, intervalMs: INTERVAL, log });
    job.start();
    await job.whenIdle();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('pass'); // only the error name is logged
    await vi.advanceTimersByTimeAsync(INTERVAL);
    await job.whenIdle();
    expect(log.info).toHaveBeenCalledWith({ released: 3 }, expect.any(String));
    await job.stop();
  });

  it('tick() can be called directly and never rejects', async () => {
    const job = new HoldExpiryJob({
      release: () => Promise.reject(new Error('boom')),
      intervalMs: INTERVAL,
      log: silent,
    });
    await expect(job.tick()).resolves.toBeUndefined();
  });
});
