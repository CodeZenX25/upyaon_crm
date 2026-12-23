import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { HealthResponseSchema } from '@re-crm/shared';
import { disconnectDb } from '../../../lib/db';
import { resetConfigCache } from '../../../config';
import { GET } from './route';

let rs: MongoMemoryReplSet;

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
});

afterAll(async () => {
  await disconnectDb();
  await rs.stop();
});

beforeEach(async () => {
  await disconnectDb();
  resetConfigCache();
});

describe('GET /api/health', () => {
  it('returns 200 and database up when MongoDB is reachable', async () => {
    process.env.MONGODB_URI = rs.getUri();
    const res = await GET();
    expect(res.status).toBe(200);
    const body = HealthResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ success: true, error: null });
    expect(body.data).toMatchObject({ status: 'ok', database: 'up' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 503 with an error envelope when MongoDB is unreachable', async () => {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/recrm';
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({
      success: false,
      data: null,
      error: { code: 'DB_UNAVAILABLE', details: { database: 'down' } },
    });
  });

  it('recovers once the database is reachable again', async () => {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/recrm';
    expect((await GET()).status).toBe(503);
    await disconnectDb();
    resetConfigCache();
    process.env.MONGODB_URI = rs.getUri();
    expect((await GET()).status).toBe(200);
  });
});
