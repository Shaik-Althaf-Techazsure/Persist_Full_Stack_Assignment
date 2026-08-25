import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Vitest global setup.
 *
 * Runs before any test module is evaluated, which matters because
 * `config/env.ts` parses `process.env` at import time. Everything the app needs
 * is therefore configured here rather than in a shell script, so `npm test`
 * works with no external setup beyond a running Postgres.
 */
process.env.NODE_ENV = 'test';
process.env.SFS_SKIP_ENV_FILE = '1'; // never let a developer's .env leak into tests

process.env.DATABASE_URL ??=
  process.env.TEST_DATABASE_URL ?? 'postgres://sfs:sfs_dev_password@localhost:55432/sfs_test';
process.env.JWT_SECRET = 'test-secret-that-is-definitely-long-enough-1234567890';
process.env.LOG_LEVEL = 'silent';
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = mkdtempSync(path.join(tmpdir(), 'sfs-test-storage-'));
process.env.PUBLIC_WEB_ORIGIN = 'http://localhost:3000';
process.env.CORS_ORIGINS = 'http://localhost:3000';

// Small limits keep the suite fast while still exercising every boundary.
process.env.MAX_FILE_SIZE_BYTES = String(2 * 1024 * 1024);
process.env.USER_STORAGE_QUOTA_BYTES = String(5 * 1024 * 1024);
process.env.ACCESS_TOKEN_TTL_SECONDS = '900';
process.env.REFRESH_TOKEN_TTL_SECONDS = '3600';

/**
 * Creates the test database if it does not exist yet, so `npm test` works on a
 * fresh checkout with nothing but a running Postgres. Uses a raw client rather
 * than the app pool, which cannot connect to a database that is missing.
 */
const { default: pg } = await import('pg');

const url = new URL(process.env.DATABASE_URL);
const databaseName = url.pathname.slice(1);

const probe = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await probe.connect();
  await probe.end();
} catch (error) {
  // 3D000 = invalid_catalog_name, i.e. the database does not exist.
  if ((error as { code?: string }).code !== '3D000') throw error;

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  // The name comes from our own config, never from user input, but it is still
  // quoted because it cannot be passed as a bind parameter.
  await admin.query(`CREATE DATABASE "${databaseName.replace(/"/g, '""')}"`);
  await admin.end();
}
