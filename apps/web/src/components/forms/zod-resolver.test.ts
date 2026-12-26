import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EmailSchema } from '@re-crm/shared';
import en from '../../../messages/en.json';
import { zodResolver } from './zod-resolver';

const t = (key: string, values?: Record<string, string | number>) => {
  let s = (en.validation as Record<string, string>)[key] ?? key;
  for (const [k, v] of Object.entries(values ?? {})) s = s.replace(`{${k}}`, String(v));
  return s;
};
const schema = z.object({ email: EmailSchema, name: z.string().min(1) });
const run = (values: Record<string, unknown>) =>
  zodResolver<{ email: string; name: string }>(schema, t)(values as never, undefined, {} as never);

describe('zodResolver', () => {
  it('returns parsed values when valid', async () => {
    const r = await run({ email: ' A@B.CO ', name: 'x' });
    expect(r.values).toEqual({ email: 'a@b.co', name: 'x' });
    expect(r.errors).toEqual({});
  });

  it('reports an EMPTY field as required (not "invalid email") and a bad one as invalid', async () => {
    const empty = await run({ email: '', name: '' });
    expect(empty.errors).toMatchObject({
      email: { message: en.validation.required },
      name: { message: en.validation.required },
    });
    const bad = await run({ email: 'nope', name: 'x' });
    expect(bad.errors).toMatchObject({ email: { message: en.validation.email } });
  });
});
