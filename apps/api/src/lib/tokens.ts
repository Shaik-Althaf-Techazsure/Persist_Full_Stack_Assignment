import { createHash } from 'node:crypto';
import { SignJWT, jwtVerify, errors as joseErrors, type JWTPayload } from 'jose';
import { env } from '../config/env.js';
import { unauthenticated } from './errors.js';

/**
 * Two-token scheme:
 *
 *  - Access token — short-lived, stateless JWT (HS256). Cheap to verify on every
 *    request; carries a `tv` (token version) claim so a password change or
 *    "sign out everywhere" invalidates outstanding tokens without a DB lookup
 *    on the hot path being able to lie for longer than the TTL.
 *  - Refresh token — long-lived, opaque, single-use, stored server-side as a
 *    SHA-256 digest and rotated on every use (see modules/auth/auth.service.ts).
 *
 * A stolen access token expires in minutes; a stolen refresh token is detected
 * on reuse and kills the whole session family.
 */

const secret = new TextEncoder().encode(env.JWT_SECRET);

export interface AccessTokenClaims extends JWTPayload {
  sub: string;
  email: string;
  tv: number;
}

export async function signAccessToken(params: {
  userId: string;
  email: string;
  tokenVersion: number;
}): Promise<{ token: string; expiresInSeconds: number }> {
  const token = await new SignJWT({ email: params.email, tv: params.tokenVersion })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(params.userId)
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${env.ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(secret);
  return { token, expiresInSeconds: env.ACCESS_TOKEN_TTL_SECONDS };
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      algorithms: ['HS256'], // pinned: never let the token pick its own algorithm
      clockTolerance: 5,
    });
    if (typeof payload.sub !== 'string' || typeof payload.tv !== 'number') {
      throw unauthenticated('Malformed access token.');
    }
    return payload as AccessTokenClaims;
  } catch (error) {
    if (error instanceof joseErrors.JWTExpired) {
      throw unauthenticated('Access token has expired.');
    }
    throw unauthenticated('Access token is invalid.');
  }
}

/** Refresh tokens are only ever persisted as digests, like passwords. */
export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
