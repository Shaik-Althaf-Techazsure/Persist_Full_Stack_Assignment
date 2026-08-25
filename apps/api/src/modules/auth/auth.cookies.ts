import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env.js';

export const ACCESS_TOKEN_COOKIE = 'sfs_access_token';
export const REFRESH_TOKEN_COOKIE = 'sfs_refresh_token';

/**
 * Cookie strategy.
 *
 * Both tokens are httpOnly so no script — including an injected one — can read
 * them. The refresh cookie is additionally scoped to the auth path, so it is
 * not attached to ordinary API calls and cannot leak through an unrelated
 * endpoint or a verbose proxy log.
 *
 * Every path is prefixed with PUBLIC_BASE_PATH, because a cookie `Path` is
 * matched against the URL the *browser* requested, not the path the API sees
 * after a reverse proxy has stripped a prefix. Get this wrong when the app is
 * mounted under a subdirectory and the browser never sends the cookie back —
 * sessions appear to work until the first refresh, then vanish.
 *
 * Scoping the access cookie to the base path also keeps it off unrelated apps
 * sharing the same domain.
 */
const REFRESH_COOKIE_PATH = `${env.PUBLIC_BASE_PATH}/api/v1/auth`;
const ACCESS_COOKIE_PATH = env.PUBLIC_BASE_PATH === '' ? '/' : env.PUBLIC_BASE_PATH;

function baseOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    domain: env.COOKIE_DOMAIN,
    path: ACCESS_COOKIE_PATH,
  };
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
): void {
  res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
    ...baseOptions(),
    maxAge: env.ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, {
    ...baseOptions(),
    path: REFRESH_COOKIE_PATH,
    maxAge: env.REFRESH_TOKEN_TTL_SECONDS * 1000,
  });
}

export function clearAuthCookies(res: Response): void {
  // `clearCookie` only matches when path/domain/flags line up with how the
  // cookie was set, so the same options are repeated here deliberately.
  const options = baseOptions();
  res.clearCookie(ACCESS_TOKEN_COOKIE, options);
  res.clearCookie(REFRESH_TOKEN_COOKIE, { ...options, path: REFRESH_COOKIE_PATH });
}
