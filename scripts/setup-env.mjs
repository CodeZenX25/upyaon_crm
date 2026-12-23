// Copies each app's .env.example to its local env file if missing (never overwrites),
// and makes sure the API has a JWT signing secret (generated locally, never committed).
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';

const targets = [
  ['.env.example', '.env'],
  ['apps/api/.env.example', 'apps/api/.env.local'],
  ['apps/web/.env.example', 'apps/web/.env.local'],
  ['apps/worker/.env.example', 'apps/worker/.env'],
];
for (const [src, dest] of targets) {
  if (!existsSync(dest)) {
    copyFileSync(src, dest);
    console.log(`created ${dest}`);
  }
}

const apiEnv = 'apps/api/.env.local';
const rootEnv = '.env';
const hasSecret = (file) =>
  existsSync(file) && /^JWT_ACCESS_SECRET=\S{32,}/m.test(readFileSync(file, 'utf8'));
if (!process.env.JWT_ACCESS_SECRET && !hasSecret(apiEnv) && !hasSecret(rootEnv)) {
  appendFileSync(apiEnv, `\nJWT_ACCESS_SECRET=${randomBytes(48).toString('base64url')}\n`);
  console.log(`generated JWT_ACCESS_SECRET in ${apiEnv}`);
}
