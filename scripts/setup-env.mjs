// Creates the single root .env from .env.example if missing (never overwrites),
// and makes sure it has a JWT signing secret (generated locally, never committed).
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';

const rootEnv = '.env';
if (!existsSync(rootEnv)) {
  copyFileSync('.env.example', rootEnv);
  console.log(`created ${rootEnv}`);
}

const hasSecret = (file) =>
  existsSync(file) && /^JWT_ACCESS_SECRET=\S{32,}/m.test(readFileSync(file, 'utf8'));
if (!process.env.JWT_ACCESS_SECRET && !hasSecret(rootEnv)) {
  appendFileSync(rootEnv, `\nJWT_ACCESS_SECRET=${randomBytes(48).toString('base64url')}\n`);
  console.log(`generated JWT_ACCESS_SECRET in ${rootEnv}`);
}
