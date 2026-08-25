#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { copyFile, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * First-run setup: creates a .env from the example and fills in a real secret,
 * so nobody accidentally boots with the placeholder JWT_SECRET.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, '.env');
const example = path.join(root, '.env.example');

const exists = await access(target).then(
  () => true,
  () => false,
);

if (exists) {
  console.log('.env already exists — leaving it untouched.');
} else {
  await copyFile(example, target);
  const secret = randomBytes(48).toString('base64');
  const contents = (await readFile(target, 'utf8')).replace(
    /^JWT_SECRET=.*$/m,
    `JWT_SECRET=${secret}`,
  );
  await writeFile(target, contents);
  console.log('Created .env with a freshly generated JWT_SECRET.');
}

console.log('\nNext steps:');
console.log('  1. npm run db:up      # start Postgres in Docker');
console.log('  2. npm run migrate    # apply the schema');
console.log('  3. npm run dev        # API on :4400, web on :3000');
