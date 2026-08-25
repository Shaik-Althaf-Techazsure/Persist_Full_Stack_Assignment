import type { RequestHandler } from 'express';
import { verifyAccessToken } from '../lib/tokens.js';
import { unauthenticated } from '../lib/errors.js';
import { ACCESS_TOKEN_COOKIE } from '../modules/auth/auth.cookies.js';
import { findUserById } from '../modules/auth/auth.repository.js';

/**
 * Extracts the access token from either an `Authorization: Bearer` header (API
 * clients) or the httpOnly cookie (browser). Header wins when both are present.
 */
function extractToken(req: Parameters<RequestHandler>[0]): string | null {
  const header = req.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) {
    const value = header.slice(7).trim();
    if (value) return value;
  }
  const cookie = (req.cookies as Record<string, string> | undefined)?.[ACCESS_TOKEN_COOKIE];
  return cookie ?? null;
}

/**
 * Requires a valid access token.
 *
 * The token version is re-checked against the database so that a password
 * change or "sign out everywhere" takes effect immediately rather than after
 * the access token TTL. That is one indexed primary-key lookup per request —
 * a deliberate trade of a little throughput for prompt revocation. A read-heavy
 * deployment would cache this per user id with a short TTL.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const token = extractToken(req);
    if (!token) throw unauthenticated();

    const claims = await verifyAccessToken(token);
    const user = await findUserById(claims.sub);
    if (!user) throw unauthenticated('Account no longer exists.');
    if (user.tokenVersion !== claims.tv) {
      throw unauthenticated('Session is no longer valid. Please sign in again.');
    }

    req.user = { id: user.id, email: user.email, tokenVersion: user.tokenVersion };
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Attaches the user when a valid token is present but never rejects.
 * Used on public share routes so an owner previewing their own link is
 * recognised while anonymous visitors still get through.
 */
export const optionalAuthenticate: RequestHandler = async (req, _res, next) => {
  const token = extractToken(req);
  if (!token) return next();
  try {
    const claims = await verifyAccessToken(token);
    const user = await findUserById(claims.sub);
    if (user && user.tokenVersion === claims.tv) {
      req.user = { id: user.id, email: user.email, tokenVersion: user.tokenVersion };
    }
  } catch {
    // An invalid token on an optional route is simply "anonymous".
  }
  next();
};
