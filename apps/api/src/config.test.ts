import { describe, expect, it } from 'vitest';
import { ConfigError } from '@re-crm/shared';
import { loadApiConfig } from './config';

describe('api config', () => {
  it('loads valid env', () => {
    const c = loadApiConfig({ MONGODB_URI: 'mongodb://localhost:27017/x', LOG_LEVEL: 'debug' });
    expect(c.LOG_LEVEL).toBe('debug');
    expect(c.NODE_ENV).toBe('development');
  });
  it('throws when MONGODB_URI is missing', () => {
    expect(() => loadApiConfig({})).toThrow(ConfigError);
  });
  it('throws on a bad LOG_LEVEL', () => {
    expect(() => loadApiConfig({ MONGODB_URI: 'mongodb://h/x', LOG_LEVEL: 'loud' })).toThrow(
      /LOG_LEVEL/,
    );
  });
});
