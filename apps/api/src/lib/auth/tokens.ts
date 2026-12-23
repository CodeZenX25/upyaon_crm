import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, errors, jwtVerify } from 'jose';
import { ACCESS_TOKEN_TTL_SECONDS, ERROR_CODES } from '@re-crm/shared';
import { getConfig } from '../../config';
import { UnauthorizedError } from '../errors';

const TOKEN_TYPE = 'at+jwt';

let cachedKey: { secret: string; key: Uint8Array } | undefined;
function signingKey(): Uint8Array {
  const secret = getConfig().JWT_ACCESS_SECRET;
  if (cachedKey?.secret !== secret) cachedKey = { secret, key: new TextEncoder().encode(secret) };
  return cachedKey.key;
}

export interface AccessTokenClaims {
  userId: string;
  /** Refresh-token family id the access token belongs to (one per login/device). */
  sessionId: string;
  issuedAt: number; // epoch seconds
}

/** Short-lived (15 min) HS256 access token. Roles are NOT embedded: they are read from the DB. */
export async function signAccessToken(
  input: { userId: string; sessionId: string },
  now: Date = new Date(),
): Promise<{ token: string; expiresIn: number }> {
  const config = getConfig();
  const iat = Math.floor(now.getTime() / 1000);
  const token = await new SignJWT({ sid: input.sessionId })
    .setProtectedHeader({ alg: 'HS256', typ: TOKEN_TYPE })
    .setSubject(input.userId)
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ACCESS_TOKEN_TTL_SECONDS)
    .setJti(randomUUID())
    .sign(signingKey());
  return { token, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

/** Verify signature (HS256 only: no `none`, no algorithm confusion), issuer, audience, expiry. */
export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  const config = getConfig();
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      algorithms: ['HS256'],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      typ: TOKEN_TYPE,
      clockTolerance: 5,
      requiredClaims: ['sub', 'exp', 'iat', 'sid'],
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || !payload.iat)
      throw new UnauthorizedError('Invalid access token', { code: ERROR_CODES.TOKEN_INVALID });
    return { userId: payload.sub, sessionId: payload.sid, issuedAt: payload.iat };
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    if (err instanceof errors.JWTExpired)
      throw new UnauthorizedError('Access token expired', { code: ERROR_CODES.TOKEN_EXPIRED });
    throw new UnauthorizedError('Invalid access token', { code: ERROR_CODES.TOKEN_INVALID });
  }
}

/** 256-bit random opaque token (refresh, reset, invite). Only its hash is ever stored. */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 is right for high-entropy random tokens (no need for a slow KDF). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
