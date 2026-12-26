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

describe('worker outbox config', () => {
  it('has sensible defaults and validates bounds', () => {
    const c = loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x' });
    expect(c).toMatchObject({
      OUTBOX_POLL_INTERVAL_MS: 1000,
      OUTBOX_LOCK_MS: 60_000,
      OUTBOX_BACKOFF_BASE_MS: 5000,
      OUTBOX_BACKOFF_CAP_MS: 3_600_000,
    });
    expect(
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', OUTBOX_POLL_INTERVAL_MS: '250' })
        .OUTBOX_POLL_INTERVAL_MS,
    ).toBe(250);
    expect(() =>
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', OUTBOX_POLL_INTERVAL_MS: '1' }),
    ).toThrow(/OUTBOX_POLL_INTERVAL_MS/);
    expect(() => loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', OUTBOX_LOCK_MS: 'abc' })).toThrow(
      /OUTBOX_LOCK_MS/,
    );
  });
});

describe('worker hold expiry config', () => {
  it('has defaults and bounds', () => {
    const c = loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x' });
    expect(c).toMatchObject({ HOLD_EXPIRY_INTERVAL_MS: 60_000, HOLD_EXPIRY_BATCH_SIZE: 500 });
    expect(
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', HOLD_EXPIRY_INTERVAL_MS: '5000' })
        .HOLD_EXPIRY_INTERVAL_MS,
    ).toBe(5000);
    expect(() =>
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', HOLD_EXPIRY_INTERVAL_MS: '10' }),
    ).toThrow(/HOLD_EXPIRY_INTERVAL_MS/);
    expect(() =>
      loadWorkerConfig({ MONGODB_URI: 'mongodb://h/x', HOLD_EXPIRY_BATCH_SIZE: '0' }),
    ).toThrow(/HOLD_EXPIRY_BATCH_SIZE/);
  });
});
