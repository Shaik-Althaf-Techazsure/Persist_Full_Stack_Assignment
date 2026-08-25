import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * `bigint` (OID 20) arrives from `pg` as a string to avoid precision loss.
 * Byte counts and quotas in this app comfortably fit in a JS safe integer, so
 * we parse them into numbers at the driver boundary and keep the domain types
 * simple. Anything beyond Number.MAX_SAFE_INTEGER would be a 9-exabyte file.
 */
pg.types.setTypeParser(pg.types.builtins.INT8, (value: string) => Number.parseInt(value, 10));
// NUMERIC stays a string (default) — we never use it for money-free byte math.

/**
 * Builds the pool configuration from whichever connection style is configured.
 *
 * Discrete parameters win when present: they hand the password to the driver as
 * an opaque string, so a password containing `/`, `+`, `@` or `#` needs no
 * escaping. Those characters are common in `openssl rand -base64` output and
 * silently produce an unparseable URI, which surfaces as a bare
 * `TypeError: Invalid URL` at boot with the value redacted from the log.
 */
function buildPoolConfig(): pg.PoolConfig {
  const shared: pg.PoolConfig = {
    max: env.DATABASE_POOL_MAX,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
    application_name: 'sfs-api',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };

  if (env.DATABASE_HOST && env.DATABASE_USER && env.DATABASE_NAME) {
    return {
      ...shared,
      host: env.DATABASE_HOST,
      port: env.DATABASE_PORT,
      user: env.DATABASE_USER,
      password: env.DATABASE_PASSWORD,
      database: env.DATABASE_NAME,
    };
  }

  return { ...shared, connectionString: env.DATABASE_URL };
}

export const pool = new pg.Pool(buildPoolConfig());

pool.on('error', (error) => {
  // Emitted for idle clients; the pool recovers on its own but we want visibility.
  logger.error({ err: error }, 'Unexpected error on idle Postgres client');
});

export type Queryable = Pick<pg.PoolClient, 'query'>;

/** Runs `fn` inside a transaction, committing on success and rolling back on throw. */
export async function withTransaction<T>(fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error({ err: rollbackError }, 'Failed to roll back transaction');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function pingDatabase(): Promise<void> {
  await pool.query('SELECT 1');
}

export async function closePool(): Promise<void> {
  await pool.end();
}
