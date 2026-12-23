import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HealthResponseSchema } from '@re-crm/shared';
import { resetConfigCache } from '../../../config';
import { disconnectDb } from '../../../lib/db';
import { MemoryRateLimiter, setRateLimiter } from '../../../lib/rate-limit';
import { closeTestDb, openTestDb, uniqueDbUri } from '../../../test/db';
import { GET, OPTIONS } from './route';

const call = () => GET(new NextRequest('http://localhost/api/health'));

beforeAll(openTestDb);
afterAll(closeTestDb);
beforeEach(() => setRateLimiter(new MemoryRateLimiter()));

describe('GET /api/health', () => {
  it('returns 200 and database up when MongoDB is reachable', async () => {
    await openTestDb();
    const res = await call();
    expect(res.status).toBe(200);
    const body = HealthResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ success: true, error: null });
    expect(body.data).toMatchObject({ status: 'ok', database: 'up' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('returns 503 with an error envelope when MongoDB is unreachable', async () => {
    await disconnectDb();
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/recrm';
    resetConfigCache();
    const res = await call();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      success: false,
      data: null,
      error: { code: 'DB_UNAVAILABLE', details: { database: 'down' } },
    });
  });

  it('recovers once the database is reachable again', async () => {
    await disconnectDb();
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/recrm';
    resetConfigCache();
    expect((await call()).status).toBe(503);
    await disconnectDb();
    process.env.MONGODB_URI = uniqueDbUri();
    resetConfigCache();
    expect((await call()).status).toBe(200);
  });

  it('is not rate limited (monitors poll it) and answers preflight', async () => {
    for (let i = 0; i < 150; i++) expect((await call()).status).toBe(200);
    const pre = await OPTIONS(
      new NextRequest('http://localhost/api/health', { method: 'OPTIONS' }),
    );
    expect(pre.status).toBe(204);
  });
});
