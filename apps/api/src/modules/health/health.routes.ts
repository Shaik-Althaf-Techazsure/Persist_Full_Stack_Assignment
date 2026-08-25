import { Router } from 'express';
import { pingDatabase } from '../../db/pool.js';
import { getStorage } from '../../storage/index.js';
import { logger } from '../../lib/logger.js';

export const healthRouter: Router = Router();

const startedAt = Date.now();

/**
 * Liveness: is the process running? Deliberately dependency-free — a failing
 * database must not cause an orchestrator to restart a healthy process.
 */
healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'ok', uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000) });
});

/**
 * Readiness: can this instance actually serve traffic? Checks both dependencies
 * so a broken instance is pulled from the load balancer instead of failing
 * requests.
 */
healthRouter.get('/ready', async (_req, res) => {
  const checks: Record<string, { status: 'ok' | 'error'; message?: string }> = {};

  const [database, storage] = await Promise.allSettled([
    pingDatabase(),
    getStorage().healthCheck(),
  ]);

  checks.database =
    database.status === 'fulfilled'
      ? { status: 'ok' }
      : { status: 'error', message: (database.reason as Error).message };
  checks.storage =
    storage.status === 'fulfilled'
      ? { status: 'ok' }
      : { status: 'error', message: (storage.reason as Error).message };

  const healthy = Object.values(checks).every((c) => c.status === 'ok');
  if (!healthy) logger.warn({ checks }, 'Readiness check failed');

  res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', checks });
});
