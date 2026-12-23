import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS, logger } from './logger';

describe('logger redaction', () => {
  it('redacts sensitive fields', () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        out += String(chunk);
        cb();
      },
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info({ phone: '+8801700000000', user: { email: 'a@b.com', token: 't0k' } }, 'x');
    expect(out).not.toContain('+8801700000000');
    expect(out).not.toContain('a@b.com');
    expect(out).not.toContain('t0k');
    expect(out).toContain('[REDACTED]');
    expect(logger.level).toBeDefined();
  });
});
