import { describe, expect, it } from 'vitest';
import { ConfigError } from '@re-crm/shared';
import { loadApiConfig } from './config';

const SECRET = 'a-long-random-secret-for-tests-0123456789';
const base = { MONGODB_URI: 'mongodb://h/x', JWT_ACCESS_SECRET: SECRET };

describe('api config', () => {
  it('loads valid env', () => {
    const c = loadApiConfig({ ...base, LOG_LEVEL: 'debug' });
    expect(c.LOG_LEVEL).toBe('debug');
    expect(c.NODE_ENV).toBe('development');
  });
  it('throws when MONGODB_URI is missing', () => {
    expect(() => loadApiConfig({})).toThrow(ConfigError);
  });
  it('throws on a bad LOG_LEVEL', () => {
    expect(() => loadApiConfig({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('has safe auth defaults', () => {
    const c = loadApiConfig(base);
    expect(c).toMatchObject({
      COOKIE_SECURE: true,
      COOKIE_SAMESITE: 'lax',
      REFRESH_TOKEN_TTL_DAYS: 30,
      REFRESH_COOKIE_NAME: 'refresh_token',
      AUTH_RATE_LIMIT_LIMIT: 10,
    });
  });
  it('requires a JWT secret of at least 32 characters, without echoing it', () => {
    expect(() => loadApiConfig({ MONGODB_URI: 'mongodb://h/x' })).toThrow(/JWT_ACCESS_SECRET/);
    const short = 'short-secret-value';
    try {
      loadApiConfig({ MONGODB_URI: 'mongodb://h/x', JWT_ACCESS_SECRET: short });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).toContain('JWT_ACCESS_SECRET');
      expect(String(e)).not.toContain(short);
    }
  });
  it('rejects insecure cookie combinations', () => {
    expect(() =>
      loadApiConfig({ ...base, COOKIE_SAMESITE: 'none', COOKIE_SECURE: 'false' }),
    ).toThrow(/requires/);
    expect(() =>
      loadApiConfig({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    ).toThrow(/COOKIE_SECURE/);
    expect(() => loadApiConfig({ ...base, REFRESH_COOKIE_NAME: 'bad name;' })).toThrow(
      /REFRESH_COOKIE_NAME/,
    );
  });
  it('rejects a placeholder secret in production', () => {
    expect(() =>
      loadApiConfig({
        ...base,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'change-me-change-me-change-me-change-me',
      }),
    ).toThrow(/placeholder/);
    expect(() => loadApiConfig({ ...base, NODE_ENV: 'production' })).not.toThrow();
  });
});
