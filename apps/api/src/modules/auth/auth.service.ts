import { env } from '../../config/env.js';
import { withTransaction } from '../../db/pool.js';
import { conflict, invalidCredentials, unauthenticated } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { hashPassword, verifyPassword, dummyHash } from '../../lib/passwords.js';
import { newOpaqueToken, newUuid } from '../../lib/ids.js';
import { hashOpaqueToken, signAccessToken } from '../../lib/tokens.js';
import * as repo from './auth.repository.js';
import type { PublicUser, UserRecord } from './auth.types.js';

export interface SessionContext {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface IssuedSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
    storage: {
      usedBytes: user.storageUsedBytes,
      quotaBytes: env.USER_STORAGE_QUOTA_BYTES,
    },
  };
}

/** Mints an access token plus a fresh refresh token belonging to `familyId`. */
async function issueSession(
  user: UserRecord,
  familyId: string,
  context: SessionContext,
): Promise<IssuedSession> {
  const refreshToken = newOpaqueToken();
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000);

  await repo.insertRefreshToken({
    userId: user.id,
    familyId,
    tokenHash: hashOpaqueToken(refreshToken),
    expiresAt,
    userAgent: context.userAgent ?? null,
    ipAddress: context.ipAddress ?? null,
  });

  const { token, expiresInSeconds } = await signAccessToken({
    userId: user.id,
    email: user.email,
    tokenVersion: user.tokenVersion,
  });

  return {
    user: toPublicUser(user),
    accessToken: token,
    refreshToken,
    expiresIn: expiresInSeconds,
  };
}

export async function register(
  input: { email: string; password: string; displayName: string },
  context: SessionContext,
): Promise<IssuedSession> {
  const existing = await repo.findUserByEmail(input.email);
  if (existing) {
    // Registration inevitably discloses whether an address is taken; the honest
    // 409 is more useful than a fake success that strands the real owner.
    throw conflict('An account with that email address already exists.', 'EMAIL_TAKEN');
  }

  const passwordHash = await hashPassword(input.password);
  const user = await repo.insertUser({
    email: input.email,
    passwordHash,
    displayName: input.displayName,
  });

  logger.info({ userId: user.id }, 'User registered');
  return issueSession(user, newUuid(), context);
}

export async function login(
  input: { email: string; password: string },
  context: SessionContext,
): Promise<IssuedSession> {
  const user = await repo.findUserByEmail(input.email);

  // Always run a verification, even for an unknown address, so response time
  // does not reveal which accounts exist.
  const hash = user?.passwordHash ?? (await dummyHash());
  const passwordMatches = await verifyPassword(hash, input.password);

  if (!user || !passwordMatches) {
    logger.warn({ email: input.email }, 'Failed login attempt');
    throw invalidCredentials();
  }

  logger.info({ userId: user.id }, 'User logged in');
  return issueSession(user, newUuid(), context);
}

/**
 * Refresh-token rotation with reuse detection.
 *
 * A refresh token is single-use. Presenting one that has already been rotated
 * means either a race (rare) or that a token was stolen and replayed. We cannot
 * tell the two apart, so we take the safe branch: revoke every token in the
 * family, forcing a fresh interactive login.
 */
export async function refreshSession(
  refreshToken: string,
  context: SessionContext,
): Promise<IssuedSession> {
  const tokenHash = hashOpaqueToken(refreshToken);

  /**
   * Reuse detection is recorded here and acted on *after* the transaction
   * unwinds. Revoking the family inside the transaction would be undone by the
   * rollback that the `throw` below triggers, silently leaving the attacker's
   * (and the victim's) other tokens live — the exact failure this defence
   * exists to prevent.
   */
  let reuse: { familyId: string; userId: string } | null = null;

  try {
    return await withTransaction(async (tx) => {
      const consumed = await repo.consumeRefreshToken(tokenHash, tx);

      if (!consumed) {
        const known = await repo.findRefreshTokenByHash(tokenHash, tx);
        if (known?.revokedAt) reuse = { familyId: known.familyId, userId: known.userId };
        throw unauthenticated('Session expired. Please sign in again.');
      }

      const user = await repo.findUserById(consumed.userId, tx);
      if (!user) throw unauthenticated('Account no longer exists.');

      const next = newOpaqueToken();
      const created = await repo.insertRefreshToken(
        {
          userId: user.id,
          familyId: consumed.familyId, // rotation keeps the lineage intact
          tokenHash: hashOpaqueToken(next),
          expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000),
          userAgent: context.userAgent ?? null,
          ipAddress: context.ipAddress ?? null,
        },
        tx,
      );
      await repo.linkReplacement(consumed.id, created.id, tx);

      const { token, expiresInSeconds } = await signAccessToken({
        userId: user.id,
        email: user.email,
        tokenVersion: user.tokenVersion,
      });

      return {
        user: toPublicUser(user),
        accessToken: token,
        refreshToken: next,
        expiresIn: expiresInSeconds,
      };
    });
  } catch (error) {
    if (reuse) {
      const { familyId, userId } = reuse;
      const revoked = await repo.revokeFamily(familyId, 'reuse-detected');
      logger.error(
        { userId, familyId, revoked },
        'Refresh token reuse detected — session family revoked',
      );
    }
    throw error;
  }
}

/** Revokes the presented session. Missing or unknown tokens are a no-op. */
export async function logout(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  const record = await repo.findRefreshTokenByHash(hashOpaqueToken(refreshToken));
  if (record && !record.revokedAt) {
    await repo.revokeFamily(record.familyId, 'logout');
  }
}

export async function logoutEverywhere(userId: string): Promise<void> {
  await repo.revokeAllForUser(userId, 'logout-all');
}

export async function changePassword(
  userId: string,
  input: { currentPassword: string; newPassword: string },
  context: SessionContext,
): Promise<IssuedSession> {
  const user = await repo.findUserById(userId);
  if (!user) throw unauthenticated();

  const withSecret = await repo.findUserByEmail(user.email);
  if (!withSecret || !(await verifyPassword(withSecret.passwordHash, input.currentPassword))) {
    throw invalidCredentials();
  }

  const passwordHash = await hashPassword(input.newPassword);
  const tokenVersion = await repo.updateUserPassword(userId, passwordHash);
  // Everything issued before the change stops working immediately.
  await repo.revokeAllForUser(userId, 'password-changed');

  logger.info({ userId }, 'Password changed; all sessions revoked');
  return issueSession({ ...user, tokenVersion }, newUuid(), context);
}

export async function updateProfile(
  userId: string,
  input: { displayName: string },
): Promise<PublicUser> {
  const updated = await repo.updateUserProfile(userId, input);
  if (!updated) throw unauthenticated();
  return toPublicUser(updated);
}

export async function getProfile(userId: string): Promise<PublicUser> {
  const user = await repo.findUserById(userId);
  if (!user) throw unauthenticated();
  return toPublicUser(user);
}
