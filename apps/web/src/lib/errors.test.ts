import { describe, expect, it } from 'vitest';
import en from '../../messages/en.json';
import { ApiClientError } from './api/client';
import { errorMessage, type ErrorTranslator } from './errors';

const t = ((key: string) => (en.errors as Record<string, string>)[key]) as ErrorTranslator;
t.has = (key: string) => key in en.errors;

describe('errorMessage', () => {
  it('maps API codes to translated text and never exposes the server message', () => {
    const err = new ApiClientError('INVALID_CREDENTIALS', 'SERVER INTERNAL TEXT', 401);
    expect(errorMessage(err, t)).toBe(en.errors.INVALID_CREDENTIALS);
    expect(errorMessage(err, t)).not.toContain('SERVER');
  });
  it('maps network failures, unknown codes and non-API errors', () => {
    expect(errorMessage(new ApiClientError('NETWORK', 'x', 0), t)).toBe(en.errors.NETWORK);
    expect(errorMessage(new ApiClientError('SOMETHING_NEW', 'x', 400), t)).toBe(en.errors.UNKNOWN);
    expect(errorMessage(new Error('boom'), t)).toBe(en.errors.UNKNOWN);
  });
});
