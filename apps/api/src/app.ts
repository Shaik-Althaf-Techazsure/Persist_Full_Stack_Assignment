import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { acceptedExtensions } from './security/contentType.js';
import { logger } from './lib/logger.js';
import { requestContext } from './middleware/requestContext.js';
import { corsMiddleware, securityHeaders } from './middleware/security.js';
import { csrfGuard } from './middleware/csrf.js';
import { negotiateJson } from './middleware/negotiation.js';
import { globalRateLimit } from './middleware/rateLimit.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { filesRouter, publicFilesRouter } from './modules/files/files.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { buildOpenApiDocument } from './docs/openapi.js';

/**
 * Builds the Express application.
 *
 * Exported as a factory (rather than a module-level singleton) so tests can
 * mount a fresh app against supertest without starting a listener.
 */
export function createApp(): Express {
  const app = express();

  // Behind a proxy, `req.ip` and `req.protocol` are only trustworthy when the
  // hop count is configured explicitly. `trust proxy: true` would let any
  // client forge X-Forwarded-For and defeat IP-based rate limiting.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.set('etag', false); // downloads set their own strong validators

  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as { id?: string }).id ?? 'unknown',
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      // Health checks would otherwise dominate the log volume.
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
    }),
  );

  app.use(securityHeaders);
  app.use(corsMiddleware);
  app.use(cookieParser());

  // A small JSON limit is intentional: file bytes arrive as multipart, never as
  // JSON, so nothing legitimate needs a large body here.
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use('/api/v1', globalRateLimit);
  app.use('/api/v1', csrfGuard);

  app.use('/api/v1/health', healthRouter);
  // Content negotiation applies to the JSON surface. Download routes are
  // excluded: they legitimately produce arbitrary binary types, and browsers
  // send narrow Accept headers on navigations that would otherwise be refused.
  app.use('/api/v1/auth', negotiateJson, authRouter);
  app.use('/api/v1/files', filesRouter);
  app.use('/api/v1/public', publicFilesRouter);

  // Machine-readable API description. Served from the app so the documented
  // limits always match the running configuration.
  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(buildOpenApiDocument());
  });

  /**
   * Upload constraints, so a client can discover what the server accepts rather
   * than duplicating the policy and drifting out of sync with it.
   */
  app.get('/api/v1/uploads/constraints', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      data: {
        maxFileSizeBytes: env.MAX_FILE_SIZE_BYTES,
        userQuotaBytes: env.USER_STORAGE_QUOTA_BYTES,
        allowedExtensions: acceptedExtensions(),
        multipartFieldName: 'file',
      },
    });
  });

  app.get('/api/v1', (_req, res) => {
    res.json({
      data: {
        name: 'Secure File Storage API',
        version: '1.0.0',
        documentation: '/api/v1/openapi.json',
        endpoints: {
          auth: '/api/v1/auth',
          files: '/api/v1/files',
          publicShares: '/api/v1/public/files/:slug',
          health: '/api/v1/health/live',
        },
      },
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
