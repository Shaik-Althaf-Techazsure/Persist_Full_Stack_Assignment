import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { closePool, pingDatabase } from './db/pool.js';
import { migrateUp } from './db/migrate.js';
import { getStorage } from './storage/index.js';
import { startMaintenanceJobs } from './jobs/maintenance.js';

/**
 * Process entrypoint: verify dependencies, apply migrations, then listen.
 * Booting into a broken state is worse than refusing to boot.
 */
async function main(): Promise<void> {
  await pingDatabase();
  logger.info('Database connection established');

  const { applied } = await migrateUp();
  if (applied.length > 0) logger.info({ applied }, 'Database migrations applied');

  const storage = getStorage();
  await storage.healthCheck();
  logger.info({ driver: storage.name }, 'Storage backend reachable');

  const app = createApp();
  const server = createServer(app);

  // Large uploads over a slow link can legitimately keep a socket open for a
  // long time; the defaults (~5 min) would kill a 100 MB upload on 3G.
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 61_000;

  const stopJobs = startMaintenanceJobs();

  server.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, env: env.NODE_ENV, storage: storage.name },
      'Secure File Storage API listening',
    );
  });

  /**
   * Graceful shutdown: stop accepting connections, let in-flight requests
   * finish (an upload may be mid-stream), then release the pool. A hard timer
   * guarantees the process eventually exits even if a socket refuses to close.
   */
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');

    const forceExit = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 30_000);
    forceExit.unref();

    stopJobs();
    server.close(async (error) => {
      if (error) logger.error({ err: error }, 'Error while closing HTTP server');
      await closePool().catch((poolError) => logger.error({ err: poolError }, 'Error closing pool'));
      clearTimeout(forceExit);
      logger.info('Shutdown complete');
      process.exit(error ? 1 : 0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// An unhandled rejection leaves the process in an unknown state; log loudly and
// let the supervisor restart it rather than limping on.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught exception');
  process.exit(1);
});

main().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start API');
  process.exit(1);
});
