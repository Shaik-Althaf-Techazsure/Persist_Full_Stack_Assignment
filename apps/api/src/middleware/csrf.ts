import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { env } from '../config/env.js';

/**
 * CSRF protection for cookie-authenticated requests.
 *
 * Because credentials can travel in a cookie, a state-changing request must be
 * proven to originate from an allowed site. Two independent signals are used:
 *
 *  - `Sec-Fetch-Site`, sent by all current browsers and not settable by script.
 *    `same-origin` / `same-site` / `none` (a direct navigation) are accepted;
 *    `cross-site` is refused.
 *  - `Origin`, checked against the CORS allowlist as a fallback for clients
 *    that do not send Fetch Metadata.
 *
 * Requests authenticated with an `Authorization` header are exempt: a bearer
 * token is not attached ambiently by the browser, so there is nothing to forge.
 * This is the same reasoning that makes SameSite cookies effective, applied
 * explicitly rather than relying on browser defaults alone.
 */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const csrfGuard: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  // Bearer-token clients (CLI, server-to-server) are not exposed to CSRF.
  if (req.get('authorization')?.toLowerCase().startsWith('bearer ')) return next();

  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite) {
    if (fetchSite === 'cross-site') {
      return next(
        new AppError(403, 'CSRF_REJECTED', 'Cross-site state-changing requests are not allowed.'),
      );
    }
    return next();
  }

  const origin = req.get('origin');
  if (origin && !env.CORS_ORIGINS.includes(origin)) {
    return next(new AppError(403, 'CSRF_REJECTED', 'Request origin is not allowed.'));
  }

  return next();
};
