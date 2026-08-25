import rateLimit, { ipKeyGenerator, type Options } from 'express-rate-limit';
import { env, isTest } from '../config/env.js';
import { AppError } from '../lib/errors.js';

/**
 * Rate limiting.
 *
 * The in-memory store is correct for a single process. A multi-replica
 * deployment should swap in a shared store (`rate-limit-redis`) — the only
 * change needed is the `store` option below.
 *
 * Authenticated requests are keyed by user id so one abusive user cannot
 * exhaust the budget of everyone behind the same NAT/proxy IP.
 */
function keyGenerator(req: Parameters<Options['keyGenerator']>[0]): string {
  const userId = (req as { user?: { id: string } }).user?.id;
  // `ipKeyGenerator` normalises IPv6 to a /64 so a single host cannot rotate
  // through its address range to reset the counter.
  return userId ? `user:${userId}` : `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}

function build(options: { windowSeconds: number; max: number; message: string }) {
  return rateLimit({
    windowMs: options.windowSeconds * 1000,
    limit: isTest ? 100_000 : options.max, // effectively disabled under test
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator,
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', options.message));
    },
  });
}

/** Broad safety net applied to the whole API surface. */
export const globalRateLimit = build({
  windowSeconds: env.RATE_LIMIT_GLOBAL_WINDOW_SECONDS,
  max: env.RATE_LIMIT_GLOBAL_MAX,
  message: 'Too many requests. Please slow down and try again shortly.',
});

/** Strict limit on credential endpoints to blunt password spraying. */
export const authRateLimit = build({
  windowSeconds: env.RATE_LIMIT_AUTH_WINDOW_SECONDS,
  max: env.RATE_LIMIT_AUTH_MAX,
  message: 'Too many authentication attempts. Please try again later.',
});

/**
 * Downloads get their own budget, as the OWASP File Upload Cheat Sheet calls
 * for: without a download limit a single shared link is a free bandwidth
 * amplifier that anyone can point at the service.
 */
export const downloadRateLimit = build({
  windowSeconds: env.RATE_LIMIT_DOWNLOAD_WINDOW_SECONDS,
  max: env.RATE_LIMIT_DOWNLOAD_MAX,
  message: 'Download limit reached. Please wait before downloading more files.',
});

/** Uploads are expensive in bandwidth and storage, so they get their own budget. */
export const uploadRateLimit = build({
  windowSeconds: env.RATE_LIMIT_UPLOAD_WINDOW_SECONDS,
  max: env.RATE_LIMIT_UPLOAD_MAX,
  message: 'Upload limit reached. Please wait before uploading more files.',
});
