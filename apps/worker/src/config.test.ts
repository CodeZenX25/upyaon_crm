import { describe, expect, it } from 'vitest';
import { ConfigError } from '@re-crm/shared';
import { loadWorkerConfig } from './config';

describe('worker config', () => {
  it('loads valid env with defaults', () => {
    const c = loadWorkerConfig({ MONGODB_URI: 'mongodb+srv://u:p@cluster/db' });
    expect(c).toMatchObject({ NODE_ENV: 'development', LOG_LEVEL: 'info' });
  });
  it('fails fast when MONGODB_URI is missing', () => {
    expect(() => loadWorkerConfig({})).toThrow(ConfigError);
  });
  it('rejects a non-mongodb URI', () => {
    expect(() => loadWorkerConfig({ MONGODB_URI: 'postgres://x' })).toThrow(/MONGODB_URI/);
  });
});
