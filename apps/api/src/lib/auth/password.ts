import { hash, verify } from '@node-rs/argon2';

/**
 * argon2id with the OWASP-recommended minimum (m=19 MiB, t=2, p=1). The parameters are encoded in
 * the hash string itself, so they can be raised later without breaking existing hashes.
 */
const ARGON2ID = 2; // Algorithm.Argon2id (also the library default); explicit on purpose
const OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

let dummyHash: Promise<string> | undefined;

/**
 * Verify a password. When there is no hash (unknown user, invited user) we still run a full
 * argon2 verification against a throw-away hash so response time does not reveal whether the
 * account exists.
 */
export async function verifyPassword(
  storedHash: string | null,
  password: string,
): Promise<boolean> {
  if (!storedHash) {
    dummyHash ??= hashPassword('dummy-password-for-timing-equalization');
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  try {
    return await verify(storedHash, password);
  } catch {
    return false; // malformed hash must never throw into the login flow
  }
}
