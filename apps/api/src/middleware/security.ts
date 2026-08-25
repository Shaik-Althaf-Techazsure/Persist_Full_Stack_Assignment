import cors from 'cors';
import helmet from 'helmet';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

/**
 * Baseline security headers for JSON responses. Download responses get a
 * stricter, content-specific set (see lib/http.ts).
 */
export const securityHeaders: RequestHandler = helmet({
  // The API serves JSON, not documents; a locked-down CSP costs nothing.
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'same-site' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: env.NODE_ENV === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
});

/**
 * CORS with an explicit allowlist. `credentials: true` means the wildcard
 * origin is not an option — every allowed origin must be named.
 */
export const corsMiddleware: RequestHandler = cors({
  origin(origin, callback) {
    // Same-origin requests, curl, and server-to-server calls send no Origin.
    if (!origin) return callback(null, true);
    if (env.CORS_ORIGINS.includes(origin)) return callback(null, true);
    callback(new AppError(403, 'FORBIDDEN', `Origin ${origin} is not allowed.`));
  },
  credentials: true,
  methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
  exposedHeaders: ['X-Request-Id', 'Content-Disposition', 'Content-Range', 'Accept-Ranges'],
  maxAge: 600,
});
