import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BooleanEnvSchema,
  CsvEnvSchema,
  DEFAULT_PAGE_SIZE,
  ERROR_CODES,
  HealthResponseSchema,
  MAX_PAGE_SIZE,
  OUTBOX_DESTINATIONS,
  OutboxEventFieldsSchema,
  PaginationParamsSchema,
  REDACT_PATHS,
  intEnv,
} from './index';

describe('env helpers', () => {
  it('BooleanEnvSchema defaults to false and parses "true"/"false" only', () => {
    expect(BooleanEnvSchema.parse(undefined)).toBe(false);
    expect(BooleanEnvSchema.parse('true')).toBe(true);
    expect(BooleanEnvSchema.parse('false')).toBe(false);
    expect(BooleanEnvSchema.safeParse('yes').success).toBe(false);
    expect(BooleanEnvSchema.safeParse('1').success).toBe(false);
  });

  it('intEnv coerces strings, applies default and enforces bounds', () => {
    const s = intEnv(10, 1, 100);
    expect(s.parse(undefined)).toBe(10);
    expect(s.parse('42')).toBe(42);
    for (const bad of ['0', '101', '1.5', 'abc']) expect(s.safeParse(bad).success).toBe(false);
  });

  it('CsvEnvSchema splits, trims and drops empties', () => {
    expect(CsvEnvSchema.parse(undefined)).toEqual([]);
    expect(CsvEnvSchema.parse('')).toEqual([]);
    expect(CsvEnvSchema.parse(' a , b,, c ')).toEqual(['a', 'b', 'c']);
  });
});

describe('PaginationParamsSchema', () => {
  it('applies defaults and coerces', () => {
    expect(PaginationParamsSchema.parse({})).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
    expect(PaginationParamsSchema.parse({ page: '2', pageSize: '50', sort: '-name' })).toEqual({
      page: 2,
      pageSize: 50,
      sort: '-name',
    });
  });
  it('rejects out-of-range values', () => {
    for (const bad of [
      { page: 0 },
      { pageSize: 0 },
      { pageSize: MAX_PAGE_SIZE + 1 },
      { page: 'x' },
      { sort: 'x'.repeat(201) },
    ]) {
      expect(PaginationParamsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('outbox schema', () => {
  const valid = {
    type: 'lead.created',
    destination: 'meta_capi',
    aggregateType: 'lead',
    aggregateId: '1',
    payload: { leadId: '1' },
    status: 'pending',
    attempts: 0,
    maxAttempts: 8,
    nextAttemptAt: new Date(),
    lockedUntil: null,
    lockedBy: null,
    lastError: null,
    processedAt: null,
    dedupeKey: 'evt:meta_capi',
  };
  it('accepts a valid document and every destination', () => {
    expect(OutboxEventFieldsSchema.safeParse(valid).success).toBe(true);
    for (const d of OUTBOX_DESTINATIONS) {
      expect(OutboxEventFieldsSchema.safeParse({ ...valid, destination: d }).success).toBe(true);
    }
  });
  it('rejects unknown types, destinations and statuses', () => {
    for (const bad of [
      { type: 'lead.deleted' },
      { destination: 'fax' },
      { status: 'weird' },
      { attempts: -1 },
      { maxAttempts: 0 },
    ]) {
      expect(OutboxEventFieldsSchema.safeParse({ ...valid, ...bad }).success).toBe(false);
    }
  });
});

describe('misc shared constants', () => {
  it('error codes are unique strings equal to their keys', () => {
    for (const [k, v] of Object.entries(ERROR_CODES)) expect(v).toBe(k);
  });
  it('REDACT_PATHS covers the sensitive keys at several depths', () => {
    for (const p of [
      'password',
      'phone',
      'email',
      'token',
      '*.email',
      '*.*.phone',
      'req.headers.authorization',
    ]) {
      expect(REDACT_PATHS).toContain(p);
    }
  });
  it('HealthResponseSchema validates the envelope', () => {
    expect(
      HealthResponseSchema.safeParse({
        success: true,
        data: { status: 'ok', database: 'up', timestamp: 't' },
        error: null,
      }).success,
    ).toBe(true);
    expect(
      HealthResponseSchema.safeParse({
        success: false,
        data: null,
        error: { code: 'X', message: 'm' },
      }).success,
    ).toBe(true);
    expect(z.object({}).safeParse({}).success).toBe(true);
  });
});
