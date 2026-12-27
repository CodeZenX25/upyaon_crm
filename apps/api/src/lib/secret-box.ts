import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../config';
import { ServiceUnavailableError } from './errors';

const VERSION = 'v1';

function key(): Buffer {
  const k = getConfig().SECRETS_ENCRYPTION_KEY;
  if (!k)
    throw new ServiceUnavailableError('SECRETS_ENCRYPTION_KEY is not set', {
      code: ERROR_CODES.META_NOT_CONFIGURED,
    });
  return Buffer.from(k, 'base64');
}

/**
 * AES-256-GCM. `context` (e.g. the page id) is authenticated but not stored: a value copied onto
 * another record cannot be decrypted there.
 */
export function encryptSecret(plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/** Throws if the key, the context or the value is wrong. The error never contains the value. */
export function decryptSecret(sealed: string, context: string): string {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || !data) throw new Error('unknown secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'), {
    authTagLength: 16,
  });
  d.setAAD(Buffer.from(context));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}
