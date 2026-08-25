import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `tsc` emits JavaScript only, so the .sql migration files have to be copied
 * into dist/ for the compiled build to find them.
 */
const root = path.dirname(fileURLToPath(import.meta.url));
const from = path.join(root, '..', 'src', 'db', 'migrations');
const to = path.join(root, '..', 'dist', 'db', 'migrations');

await mkdir(to, { recursive: true });
await cp(from, to, { recursive: true });
console.log(`Copied migrations -> ${path.relative(process.cwd(), to)}`);
