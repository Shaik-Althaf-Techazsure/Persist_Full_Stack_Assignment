import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, closePool } from './pool.js';
import { logger } from '../lib/logger.js';

/**
 * Minimal forward-only SQL migration runner.
 *
 * Each file in ./migrations runs exactly once, inside its own transaction, in
 * filename order. A checksum is stored so an already-applied migration cannot
 * be edited unnoticed. An advisory lock makes concurrent boots safe (e.g. when
 * several API replicas start at the same time).
 */

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const ADVISORY_LOCK_KEY = 776_2113; // arbitrary but stable

type MigrationFile = { name: string; sql: string; checksum: string };

async function loadMigrations(): Promise<MigrationFile[]> {
  const entries = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  return Promise.all(
    entries.map(async (name) => {
      const sql = await readFile(path.join(MIGRATIONS_DIR, name), 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

async function ensureMigrationsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        text        PRIMARY KEY,
      checksum    text        NOT NULL,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function migrateUp(): Promise<{ applied: string[] }> {
  await ensureMigrationsTable();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    const migrations = await loadMigrations();
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations',
    );
    const alreadyApplied = new Map(rows.map((r) => [r.name, r.checksum]));

    for (const migration of migrations) {
      const previous = alreadyApplied.get(migration.name);
      if (previous) {
        if (previous !== migration.checksum) {
          throw new Error(
            `Migration "${migration.name}" was modified after it was applied. ` +
              'Create a new migration instead of editing history.',
          );
        }
        continue;
      }
      logger.info({ migration: migration.name }, 'Applying migration');
      try {
        await client.query('BEGIN');
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          migration.name,
          migration.checksum,
        ]);
        await client.query('COMMIT');
        applied.push(migration.name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration "${migration.name}" failed: ${(error as Error).message}`, {
          cause: error,
        });
      }
    }
    return { applied };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

export async function migrationStatus(): Promise<
  Array<{ name: string; applied: boolean; appliedAt: Date | null }>
> {
  await ensureMigrationsTable();
  const migrations = await loadMigrations();
  const { rows } = await pool.query<{ name: string; applied_at: Date }>(
    'SELECT name, applied_at FROM schema_migrations',
  );
  const map = new Map(rows.map((r) => [r.name, r.applied_at]));
  return migrations.map((m) => ({
    name: m.name,
    applied: map.has(m.name),
    appliedAt: map.get(m.name) ?? null,
  }));
}

/** CLI entrypoint: `tsx src/db/migrate.ts up | status`. */
const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (invokedDirectly) {
  const command = process.argv[2] ?? 'up';
  try {
    if (command === 'up') {
      const { applied } = await migrateUp();
      logger.info(
        { count: applied.length, applied },
        applied.length ? 'Migrations applied' : 'Database already up to date',
      );
    } else if (command === 'status') {
      const status = await migrationStatus();
      for (const row of status) {
        logger.info(
          { migration: row.name, applied: row.applied, appliedAt: row.appliedAt },
          row.applied ? 'applied' : 'pending',
        );
      }
    } else {
      logger.error({ command }, 'Unknown command. Use "up" or "status".');
      process.exitCode = 1;
    }
  } catch (error) {
    logger.error({ err: error }, 'Migration failed');
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
