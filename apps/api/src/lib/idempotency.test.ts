import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@re-crm/shared';
import { IdempotencyKeyModel } from '../models/idempotency-key.model';
import { closeTestDb, openTestDb } from '../test/db';
import { BadRequestError } from './errors';
import { getIdempotencyKey, hashRequest, runIdempotent } from './idempotency';

beforeAll(openTestDb);
afterAll(closeTestDb);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const uniq = () => `key-${Date.now()}-${n++}-abcdefgh`;
const opts = (key: string, body = 'body-1') => ({
  scope: 'test-webhook',
  key,
  requestHash: hashRequest(body),
  pollMs: 10,
});

describe('runIdempotent', () => {
  it('runs fn on the first call and stores the response', async () => {
    const key = uniq();
    let runs = 0;
    const r = await runIdempotent(opts(key), async () => {
      runs++;
      return { status: 201, data: { id: 'lead-1' } };
    });
    expect(r).toEqual({ status: 201, data: { id: 'lead-1' }, replayed: false });
    expect(runs).toBe(1);
    const stored = await IdempotencyKeyModel.findOne({ scope: 'test-webhook', key }).lean();
    expect(stored?.status).toBe('completed');
    expect(stored?.response?.status).toBe(201);
  });

  it('replays the stored response for a sequential duplicate without running fn again', async () => {
    const key = uniq();
    let runs = 0;
    const fn = async () => ({ status: 200, data: { run: ++runs } });
    const first = await runIdempotent(opts(key), fn);
    const second = await runIdempotent(opts(key), fn);
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ status: 200, data: { run: 1 }, replayed: true });
    expect(runs).toBe(1);
  });

  it('CONCURRENT duplicate requests execute fn exactly once and all get the same result', async () => {
    const key = uniq();
    let runs = 0;
    const fn = async () => {
      runs++;
      await sleep(200); // slow enough that every duplicate arrives while the first is running
      return { status: 200, data: { created: 'lead-xyz' } };
    };
    const results = await Promise.all(
      Array.from({ length: 12 }, () => runIdempotent(opts(key), fn)),
    );
    expect(runs).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(results.filter((r) => r.replayed)).toHaveLength(11);
    for (const r of results) expect(r.data).toEqual({ created: 'lead-xyz' });
    expect(await IdempotencyKeyModel.countDocuments({ scope: 'test-webhook', key })).toBe(1);
  });

  it('different keys and different scopes are independent', async () => {
    let runs = 0;
    const fn = async () => ({ status: 200, data: ++runs });
    await runIdempotent(opts(uniq()), fn);
    await runIdempotent(opts(uniq()), fn);
    const key = uniq();
    await runIdempotent(opts(key), fn);
    await runIdempotent({ ...opts(key), scope: 'other-scope' }, fn);
    expect(runs).toBe(4);
  });

  it('same key with a different body is rejected with 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const key = uniq();
    await runIdempotent(opts(key, 'A'), async () => ({ status: 200, data: 1 }));
    await expect(
      runIdempotent(opts(key, 'B'), async () => ({ status: 200, data: 2 })),
    ).rejects.toMatchObject({ status: 422, code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED });
  });

  it('releases the key when fn fails, so the provider retry can succeed', async () => {
    const key = uniq();
    await expect(
      runIdempotent(opts(key), async () => {
        throw new Error('downstream down');
      }),
    ).rejects.toThrow('downstream down');
    expect(await IdempotencyKeyModel.countDocuments({ scope: 'test-webhook', key })).toBe(0);
    const retry = await runIdempotent(opts(key), async () => ({ status: 200, data: 'ok' }));
    expect(retry.replayed).toBe(false);
  });

  it('does not mistake a duplicate-key error thrown BY fn for a lost race', async () => {
    const key = uniq();
    let runs = 0;
    const err = Object.assign(new Error('E11000 from the business insert'), { code: 11000 });
    await expect(
      runIdempotent(opts(key), async () => {
        runs++;
        throw err;
      }),
    ).rejects.toBe(err);
    expect(runs).toBe(1);
  });

  it('returns 409 IDEMPOTENCY_IN_PROGRESS if the first request is still running after waitMs', async () => {
    const key = uniq();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = runIdempotent(opts(key), async () => {
      await gate;
      return { status: 200, data: 'late' };
    });
    await sleep(100);
    await expect(
      runIdempotent({ ...opts(key), waitMs: 150 }, async () => ({ status: 200, data: 'dup' })),
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS });
    release();
    expect((await first).data).toBe('late');
  });

  it('takes over a lock left by a crashed request (exactly one taker)', async () => {
    const key = uniq();
    await IdempotencyKeyModel.create({
      scope: 'test-webhook',
      key,
      requestHash: hashRequest('body-1'),
      status: 'processing',
      lockedUntil: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 60_000),
    });
    let runs = 0;
    const fn = async () => {
      runs++;
      await sleep(100);
      return { status: 200, data: 'recovered' };
    };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => runIdempotent(opts(key), fn)),
    );
    expect(runs).toBe(1);
    for (const r of results) expect(r.data).toBe('recovered');
  });

  it('has the unique index and a TTL index so keys expire automatically', async () => {
    await IdempotencyKeyModel.init();
    const indexes = await IdempotencyKeyModel.collection.indexes();
    expect(indexes.some((i) => i.unique && i.key.scope === 1 && i.key.key === 1)).toBe(true);
    expect(indexes.some((i) => i.key.expiresAt === 1 && i.expireAfterSeconds === 0)).toBe(true);
  });
});

describe('helpers', () => {
  it('hashRequest is deterministic and sensitive to the body', () => {
    expect(hashRequest('a')).toBe(hashRequest('a'));
    expect(hashRequest('a')).not.toBe(hashRequest('b'));
    expect(hashRequest('a')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('getIdempotencyKey validates the header', () => {
    const make = (v?: string) =>
      new Request('http://x', { headers: v ? { 'idempotency-key': v } : {} });
    expect(getIdempotencyKey(make('abc12345-ok'))).toBe('abc12345-ok');
    for (const bad of [undefined, 'short', 'has space in it!', 'x'.repeat(129), 'a$b$c$d$e$f']) {
      expect(() => getIdempotencyKey(make(bad))).toThrow(BadRequestError);
    }
    const custom = new Request('http://x', { headers: { 'x-event-id': 'evt_12345678' } });
    expect(getIdempotencyKey(custom, 'x-event-id')).toBe('evt_12345678');
  });
});
