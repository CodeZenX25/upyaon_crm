import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, MongoUriSchema, NodeEnvSchema, ok, fail, parseEnv } from './index';

const schema = z.object({ NODE_ENV: NodeEnvSchema, MONGODB_URI: MongoUriSchema });

describe('parseEnv', () => {
  it('returns typed values and applies defaults', () => {
    const cfg = parseEnv('t', schema, { MONGODB_URI: 'mongodb://localhost:27017/x' });
    expect(cfg).toEqual({ NODE_ENV: 'development', MONGODB_URI: 'mongodb://localhost:27017/x' });
  });
  it('fails fast when a required variable is missing', () => {
    expect(() => parseEnv('t', schema, {})).toThrow(ConfigError);
    expect(() => parseEnv('t', schema, {})).toThrow(/MONGODB_URI/);
  });
  it('rejects malformed values without echoing them', () => {
    try {
      parseEnv('t', schema, { MONGODB_URI: 'http://secret-host' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).not.toContain('secret-host');
      expect((e as ConfigError).issues[0]).toMatch(/MONGODB_URI/);
    }
  });
  it('rejects an invalid NODE_ENV', () => {
    expect(() =>
      parseEnv('t', schema, { NODE_ENV: 'staging', MONGODB_URI: 'mongodb://h/x' }),
    ).toThrow(/NODE_ENV/);
  });
});

describe('api envelope', () => {
  it('builds success and failure shapes', () => {
    expect(ok({ a: 1 })).toEqual({ success: true, data: { a: 1 }, error: null });
    expect(fail('X', 'boom')).toEqual({
      success: false,
      data: null,
      error: { code: 'X', message: 'boom', details: undefined },
    });
  });
});
