import type { Request, Response } from 'express';
import { unauthenticated } from '../../lib/errors.js';
import * as service from './auth.service.js';
import { REFRESH_TOKEN_COOKIE, clearAuthCookies, setAuthCookies } from './auth.cookies.js';
import type { IssuedSession } from './auth.service.js';

function sessionContext(req: Request): service.SessionContext {
  return { userAgent: req.get('user-agent') ?? null, ipAddress: req.ip ?? null };
}

/**
 * Sends the session both ways: cookies for the browser (httpOnly, so script
 * cannot exfiltrate them) and the access token in the body for non-browser
 * clients. The refresh token is deliberately *not* in the body — it only ever
 * travels in its path-scoped httpOnly cookie.
 */
function respondWithSession(res: Response, session: IssuedSession, status = 200): void {
  setAuthCookies(res, session);
  res.status(status).json({
    data: {
      user: session.user,
      accessToken: session.accessToken,
      tokenType: 'Bearer',
      expiresIn: session.expiresIn,
    },
  });
}

export async function register(req: Request, res: Response): Promise<void> {
  const session = await service.register(req.body, sessionContext(req));
  respondWithSession(res, session, 201);
}

export async function login(req: Request, res: Response): Promise<void> {
  const session = await service.login(req.body, sessionContext(req));
  respondWithSession(res, session);
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const token =
    (req.cookies as Record<string, string> | undefined)?.[REFRESH_TOKEN_COOKIE] ??
    (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined);

  if (!token) throw unauthenticated('No refresh token was provided.');

  try {
    const session = await service.refreshSession(token, sessionContext(req));
    respondWithSession(res, session);
  } catch (error) {
    // The cookie is worthless now; clearing it stops the client retrying forever.
    clearAuthCookies(res);
    throw error;
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token = (req.cookies as Record<string, string> | undefined)?.[REFRESH_TOKEN_COOKIE];
  await service.logout(token);
  clearAuthCookies(res);
  res.status(204).end();
}

export async function logoutAll(req: Request, res: Response): Promise<void> {
  await service.logoutEverywhere(req.user!.id);
  clearAuthCookies(res);
  res.status(204).end();
}

export async function me(req: Request, res: Response): Promise<void> {
  const user = await service.getProfile(req.user!.id);
  res.json({ data: user });
}

export async function updateProfile(req: Request, res: Response): Promise<void> {
  const user = await service.updateProfile(req.user!.id, req.body);
  res.json({ data: user });
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  const session = await service.changePassword(req.user!.id, req.body, sessionContext(req));
  respondWithSession(res, session);
}
