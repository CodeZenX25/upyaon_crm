import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-redirect';

describe('safeNext', () => {
  it.each([
    ['/admin/users', '/admin/users'],
    ['/admin/users?page=2', '/admin/users?page=2'],
    ['/', '/'],
  ])('keeps the local path %s', (input, expected) => expect(safeNext(input)).toBe(expected));

  it.each([
    ['//evil.example.com'],
    ['https://evil.example.com'],
    ['/\\evil.example.com'],
    ['javascript:alert(1)'],
    [''],
    [null],
    [undefined],
    ['/login'],
    ['/login?next=/x'],
    ['/reset-password#token=abc'],
  ])('falls back for %s', (input) => expect(safeNext(input as string | null)).toBe('/'));
});
