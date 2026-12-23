import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS, logger, requestLogger, safeErrorFields } from './logger';

function capture() {
  let out = '';
  const sink = new Writable({
    write(chunk, _enc, cb) {
      out += String(chunk);
      cb();
    },
  });
  return { sink, read: () => out };
}

describe('logger redaction', () => {
  it('redacts tokens, passwords, phones and emails at several depths', () => {
    const { sink, read } = capture();
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info(
      {
        phone: '+8801700000000',
        password: 'hunter2',
        user: { email: 'a@b.com', token: 't0k3n' },
        lead: { contact: { phoneNumber: '+8801800000000', owner: { email: 'o@b.com' } } },
        req: { headers: { authorization: 'Bearer abc.def', cookie: 'sid=1' } },
        body: { refreshToken: 'r3fr3sh' },
      },
      'x',
    );
    const line = read();
    for (const secret of [
      '+8801700000000',
      'hunter2',
      'a@b.com',
      't0k3n',
      '+8801800000000',
      'o@b.com',
      'Bearer abc.def',
      'sid=1',
      'r3fr3sh',
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(line).toContain('[REDACTED]');
  });

  it('keeps non-sensitive fields', () => {
    const { sink, read } = capture();
    pino({ redact: { paths: REDACT_PATHS } }, sink).info({ leadId: '123', stage: 'new' }, 'ok');
    expect(read()).toContain('"leadId":"123"');
  });
});

describe('request-scoped logger', () => {
  it('stamps the request id and extra bindings on every line', () => {
    const log = requestLogger('req-12345678', { method: 'GET' });
    expect(log.bindings()).toMatchObject({ requestId: 'req-12345678', method: 'GET' });
    expect(logger.level).toBe('silent'); // tests run silent via vitest env
  });
});

describe('safeErrorFields', () => {
  it('keeps name, code and frames but never the message (it may hold an email or phone)', () => {
    const err = Object.assign(new Error('E11000 duplicate key { email: "rahim@example.com" }'), {
      name: 'MongoServerError',
      code: 11000,
    });
    const fields = safeErrorFields(err);
    expect(fields).toMatchObject({ errorName: 'MongoServerError', errorCode: '11000' });
    expect(JSON.stringify(fields)).not.toContain('rahim@example.com');
    expect(fields.frames?.length).toBeGreaterThan(0);
  });
  it('handles non-errors', () => {
    expect(safeErrorFields('boom')).toEqual({ errorName: 'NonError' });
    expect(safeErrorFields(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })).errorCode).toBe(
      'ECONNREFUSED',
    );
  });
});
