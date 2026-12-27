import { ERROR_CODES } from '@re-crm/shared';
import { BadRequestError } from './errors';

const tooLarge = () =>
  new BadRequestError('Upload is too large', { code: ERROR_CODES.PAYLOAD_TOO_LARGE });

/**
 * Read a text body of at most `maxBytes`. The declared Content-Length is checked first, and the
 * stream is cancelled the moment it goes over, so an oversized (or lying) upload is never held in
 * memory. Only the listed content types are accepted.
 */
export async function readLimitedText(
  req: Request,
  maxBytes: number,
  allowedTypes: readonly string[],
): Promise<string> {
  const bytes = await readLimitedBytes(req, maxBytes, allowedTypes);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** Same, but the exact bytes that were sent (needed to check a signature). */
export async function readLimitedBytes(
  req: Request,
  maxBytes: number,
  allowedTypes: readonly string[],
): Promise<Buffer> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!allowedTypes.includes(type))
    throw new BadRequestError(`Content-Type must be one of: ${allowedTypes.join(', ')}`);

  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw tooLarge();
  if (!req.body) return Buffer.alloc(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
