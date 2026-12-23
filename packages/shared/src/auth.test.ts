import { describe, expect, it } from 'vitest';
import {
  AssignRolesBodySchema,
  ChangePasswordBodySchema,
  CreateUserBodySchema,
  EmailSchema,
  LoginBodySchema,
  PasswordSchema,
  PhoneE164Schema,
  UpdateUserBodySchema,
} from './index';

describe('auth schemas', () => {
  it('normalizes email and validates E.164 phones', () => {
    expect(EmailSchema.parse('  Ali@Example.COM ')).toBe('ali@example.com');
    expect(EmailSchema.safeParse('not-an-email').success).toBe(false);
    expect(PhoneE164Schema.parse('+8801712345678')).toBe('+8801712345678');
    for (const bad of ['01712345678', '+0123456789', '+88 017', '+880-171-234', '+1234567'])
      expect(PhoneE164Schema.safeParse(bad).success).toBe(false);
  });

  it('enforces the password policy', () => {
    expect(PasswordSchema.safeParse('correct horse battery').success).toBe(true);
    expect(PasswordSchema.safeParse('short').success).toBe(false);
    expect(PasswordSchema.safeParse('Password1234').success).toBe(false); // common
    expect(PasswordSchema.safeParse(' '.repeat(14)).success).toBe(false);
    expect(PasswordSchema.safeParse('x'.repeat(129)).success).toBe(false);
  });

  it('login does not apply the password policy, change-password does', () => {
    expect(LoginBodySchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
    expect(
      ChangePasswordBodySchema.safeParse({ currentPassword: 'x', newPassword: 'short' }).success,
    ).toBe(false);
  });

  it('validates admin user bodies', () => {
    const ok = {
      name: 'Ali',
      email: 'a@b.co',
      roles: ['AGENT'],
      password: 'a long enough password',
    };
    expect(CreateUserBodySchema.safeParse(ok).success).toBe(true);
    expect(CreateUserBodySchema.safeParse({ ...ok, roles: [] }).success).toBe(false);
    expect(CreateUserBodySchema.safeParse({ ...ok, roles: ['ROOT'] }).success).toBe(false);
    expect(CreateUserBodySchema.safeParse({ ...ok, roles: ['AGENT', 'AGENT'] }).success).toBe(
      false,
    );
    expect(CreateUserBodySchema.safeParse({ ...ok, teamId: 'zzz' }).success).toBe(false);
    expect(AssignRolesBodySchema.safeParse({ roles: ['ADMIN', 'VIEWER'] }).success).toBe(true);
    expect(UpdateUserBodySchema.safeParse({}).success).toBe(false);
    expect(UpdateUserBodySchema.safeParse({ phone: null }).success).toBe(true);
  });
});
