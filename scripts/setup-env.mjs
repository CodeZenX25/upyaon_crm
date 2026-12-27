// Creates the single root .env from .env.example if missing (never overwrites),
// and makes sure it has a JWT signing secret (generated locally, never committed).
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';

const rootEnv = '.env';
if (!existsSync(rootEnv)) {
  copyFileSync('.env.example', rootEnv);
  console.log(`created ${rootEnv}`);
}

// Encrypts integration tokens at rest. Losing it means connecting the integrations again.
if (
  !process.env.SECRETS_ENCRYPTION_KEY &&
  !/^SECRETS_ENCRYPTION_KEY=\S+/m.test(readFileSync(rootEnv, 'utf8'))
) {
  appendFileSync(rootEnv, `\nSECRETS_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\n`);
  console.log(`generated SECRETS_ENCRYPTION_KEY in ${rootEnv}`);
}

const hasSecret = (file) =>
  existsSync(file) && /^JWT_ACCESS_SECRET=\S{32,}/m.test(readFileSync(file, 'utf8'));
if (!process.env.JWT_ACCESS_SECRET && !hasSecret(rootEnv)) {
  appendFileSync(rootEnv, `\nJWT_ACCESS_SECRET=${randomBytes(48).toString('base64url')}\n`);
  console.log(`generated JWT_ACCESS_SECRET in ${rootEnv}`);
}
