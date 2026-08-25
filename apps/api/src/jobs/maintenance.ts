import { getStorage } from '../storage/index.js';
import { logger } from '../lib/logger.js';
import { deleteExpiredRefreshTokens } from '../modules/auth/auth.repository.js';
import { claimGcBatch, resolveGcEntry, failGcEntry } from '../modules/files/files.repository.js';

/**
 * Background maintenance.
 *
 * Two jobs run in-process on a timer, which is the right weight for this
 * service. If it grew to many replicas these would move to a dedicated worker
 * (or pg_cron) — the queries already use `SKIP LOCKED`, so running several
 * copies concurrently is safe today.
 */

const GC_BATCH_SIZE = 25;
const GC_INTERVAL_MS = 60_000;
const TOKEN_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Deletes blobs that outlived their metadata row. Entries land here when a
 * delete or a rolled-back upload could not remove the object; the queue backs
 * off exponentially so a persistently failing key does not spin.
 */
export async function sweepOrphanedObjects(): Promise<number> {
  const storage = getStorage();
  const batch = await claimGcBatch(GC_BATCH_SIZE);
  let removed = 0;

  for (const entry of batch) {
    if (entry.storageDriver !== storage.name) continue; // a different deployment's objects
    try {
      await storage.delete(entry.storageKey);
      await resolveGcEntry(entry.id);
      removed += 1;
    } catch (error) {
      await failGcEntry(entry.id, (error as Error).message).catch(() => undefined);
      logger.warn(
        { err: error, storageKey: entry.storageKey, attempts: entry.attempts },
        'Orphan sweep failed; will retry with backoff',
      );
    }
  }

  if (removed > 0) logger.info({ removed }, 'Swept orphaned storage objects');
  return removed;
}

export async function pruneRefreshTokens(): Promise<number> {
  const deleted = await deleteExpiredRefreshTokens();
  if (deleted > 0) logger.info({ deleted }, 'Pruned expired refresh tokens');
  return deleted;
}

export function startMaintenanceJobs(): () => void {
  const run = (label: string, task: () => Promise<unknown>) => () => {
    void task().catch((error) => logger.error({ err: error, job: label }, 'Maintenance job failed'));
  };

  const gcTimer = setInterval(run('storage-gc', sweepOrphanedObjects), GC_INTERVAL_MS);
  const tokenTimer = setInterval(run('token-prune', pruneRefreshTokens), TOKEN_CLEANUP_INTERVAL_MS);

  // Timers must not hold the event loop open during a graceful shutdown.
  gcTimer.unref();
  tokenTimer.unref();

  logger.info('Maintenance jobs scheduled');
  return () => {
    clearInterval(gcTimer);
    clearInterval(tokenTimer);
  };
}
