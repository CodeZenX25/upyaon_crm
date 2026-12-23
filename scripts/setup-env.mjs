// Copies each app's .env.example to its local env file if missing (never overwrites).
import { copyFileSync, existsSync } from 'node:fs';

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
