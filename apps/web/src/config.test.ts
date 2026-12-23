import { describe, expect, it } from 'vitest';
import { ConfigError } from '@re-crm/shared';
import { loadWebConfig } from './config';

describe('web config', () => {
  it('loads a valid API_URL', () => {
    expect(loadWebConfig({ API_URL: 'http://localhost:3001' }).API_URL).toBe(
      'http://localhost:3001',
    );
  });
  it('fails fast when API_URL is missing', () => {
    expect(() => loadWebConfig({})).toThrow(ConfigError);
  });
  it('rejects a malformed API_URL', () => {
    expect(() => loadWebConfig({ API_URL: 'not a url' })).toThrow(/API_URL/);
  });
});
