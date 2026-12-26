import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ChangePasswordBodySchema,
  CreateUserBodySchema,
  ForgotPasswordBodySchema,
  LoginBodySchema,
} from '@re-crm/shared';
import en from '../../messages/en.json';
import { translateIssue } from './zod-issues';

const t = (key: string, values?: Record<string, string | number>) => {
  let s = (en.validation as Record<string, string>)[key] ?? key;
  for (const [k, v] of Object.entries(values ?? {})) s = s.replace(`{${k}}`, String(v));
  return s;
};
const firstMessage = (schema: z.ZodType, v: unknown) => {
  const r = schema.safeParse(v);
  if (r.success) throw new Error('expected failure');
  return translateIssue(r.error.issues[0] as z.core.$ZodIssue, t);
};

describe('translateIssue', () => {
  it('maps shared-schema failures to translated validation messages', () => {
    expect(firstMessage(LoginBodySchema, { email: 'a@b.co', password: '' })).toBe(
      en.validation.required,
    );
    expect(firstMessage(ForgotPasswordBodySchema, { email: 'nope' })).toBe(en.validation.email);
    expect(firstMessage(LoginBodySchema, {})).toBe(en.validation.required);
    expect(
      firstMessage(ChangePasswordBodySchema, { currentPassword: 'x', newPassword: 'short' }),
    ).toBe('Must be at least 12 characters');
    expect(
      firstMessage(ChangePasswordBodySchema, { currentPassword: 'x', newPassword: 'password1234' }),
    ).toBe(en.validation.tooCommon);
  });

  it('maps phone format and empty roles', () => {
    const base = { name: 'A', email: 'a@b.co', password: 'a-long-enough-passphrase' };
    expect(firstMessage(CreateUserBodySchema, { ...base, roles: ['AGENT'], phone: '0171' })).toBe(
      en.validation.phone,
    );
    expect(firstMessage(CreateUserBodySchema, { ...base, roles: [] })).toBe(en.validation.roles);
  });
});

describe('translateIssue for inventory fields', () => {
  it('maps number, integer, range and unit-number failures', () => {
    const num = z.number().int().min(1).max(10);
    expect(firstMessage(num, Number.NaN)).toBe(en.validation.number);
    expect(firstMessage(num, 1.5)).toBe(en.validation.integer);
    expect(firstMessage(num, 0)).toBe('Must be at least 1');
    expect(firstMessage(num, 11)).toBe('Must be at most 10');
  });
});
