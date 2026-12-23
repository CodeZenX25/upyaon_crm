import mongoose, { Schema } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetConfigCache } from '../config';
import { closeTestDb, openTestDb, uniqueDbUri } from '../test/db';
import { connectDb, disconnectDb, pingDb, withTransaction } from './db';

const Item = mongoose.model('DbTestItem', new Schema({ name: String }));

beforeAll(openTestDb);
afterAll(closeTestDb);

describe('connection manager', () => {
  it('reuses one cached connection promise for repeated and concurrent calls', async () => {
    await disconnectDb();
    const a = connectDb();
    const b = connectDb();
    expect(a).toBe(b); // concurrent callers share the in-flight connect
    const m = await a;
    expect(await connectDb()).toBe(m);
    expect(mongoose.connections.filter((c) => c.readyState === 1)).toHaveLength(1);
  });

  it('survives Next.js hot reload: re-evaluated modules reuse the same connection', async () => {
    const before = await connectDb();
    vi.resetModules(); // simulates HMR re-evaluating lib/db.ts
    const fresh = await import('./db');
    const after = await fresh.connectDb();
    expect(after).toBe(before);
    expect(mongoose.connections.filter((c) => c.readyState === 1)).toHaveLength(1);
  });

  it('does not cache a failed connection, so a later call can succeed', async () => {
    await disconnectDb();
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/nope';
    resetConfigCache();
    await expect(connectDb()).rejects.toThrow();
    process.env.MONGODB_URI = uniqueDbUri();
    resetConfigCache();
    await expect(connectDb()).resolves.toBeDefined();
    expect(await pingDb()).toBe(true);
  });

  it('pingDb is false when the database is unreachable', async () => {
    await disconnectDb();
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/nope';
    resetConfigCache();
    expect(await pingDb()).toBe(false);
    await openTestDb();
  });
});

describe('withTransaction', () => {
  it('commits all writes together and returns the callback result', async () => {
    const out = await withTransaction(async ({ session }) => {
      await Item.create([{ name: 'a' }, { name: 'b' }], { session, ordered: true });
      return 'done';
    });
    expect(out).toBe('done');
    expect(await Item.countDocuments({ name: { $in: ['a', 'b'] } })).toBe(2);
  });

  it('rolls everything back when the callback throws', async () => {
    await expect(
      withTransaction(async ({ session }) => {
        await Item.create([{ name: 'rollback-me' }], { session });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await Item.countDocuments({ name: 'rollback-me' })).toBe(0);
  });

  it('writes are invisible outside the transaction until commit', async () => {
    let seenInside = -1;
    await withTransaction(async ({ session }) => {
      await Item.create([{ name: 'isolated' }], { session });
      seenInside = await Item.countDocuments({ name: 'isolated' }); // no session: other reader
    });
    expect(seenInside).toBe(0);
    expect(await Item.countDocuments({ name: 'isolated' })).toBe(1);
  });

  it('runs afterCommit hooks only after a successful commit', async () => {
    const calls: string[] = [];
    await withTransaction(async (tx) => {
      tx.afterCommit(() => void calls.push('hook'));
      calls.push('body');
    });
    expect(calls).toEqual(['body', 'hook']);

    const rolledBack: string[] = [];
    await expect(
      withTransaction(async (tx) => {
        tx.afterCommit(() => void rolledBack.push('hook'));
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    expect(rolledBack).toEqual([]);
  });

  it('a failing afterCommit hook is logged, not thrown, and later hooks still run', async () => {
    const calls: string[] = [];
    await expect(
      withTransaction(async (tx) => {
        tx.afterCommit(() => {
          throw new Error('hook failed');
        });
        tx.afterCommit(() => void calls.push('second'));
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(['second']);
  });

  it('retries on a transient error and registers hooks only once', async () => {
    let attempts = 0;
    const hook = vi.fn();
    await withTransaction(async ({ session, afterCommit }) => {
      attempts += 1;
      await Item.create([{ name: `retry-${attempts}` }], { session });
      afterCommit(hook);
      if (attempts === 1) {
        const err = new mongoose.mongo.MongoError('transient');
        err.addErrorLabel('TransientTransactionError');
        throw err;
      }
    });
    expect(attempts).toBe(2);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(await Item.countDocuments({ name: 'retry-1' })).toBe(0); // first attempt rolled back
    expect(await Item.countDocuments({ name: 'retry-2' })).toBe(1);
  });
});
