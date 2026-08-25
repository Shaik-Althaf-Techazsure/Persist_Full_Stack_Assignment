import type { PoolClient } from 'pg';
import { pool, type Queryable } from '../../db/pool.js';
import type { RefreshTokenRecord, UserRecord, UserWithSecret } from './auth.types.js';

/**
 * Data access for users and refresh tokens.
 *
 * Every statement is parameterised — no query in this codebase is built by
 * string concatenation of user input.
 */

const USER_COLUMNS = `
  id,
  email,
  display_name    AS "displayName",
  token_version   AS "tokenVersion",
  storage_used_bytes AS "storageUsedBytes",
  created_at      AS "createdAt"
`;

export async function findUserById(id: string, db: Queryable = pool): Promise<UserRecord | null> {
  const { rows } = await db.query<UserRecord>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function findUserByEmail(
  email: string,
  db: Queryable = pool,
): Promise<UserWithSecret | null> {
  const { rows } = await db.query<UserWithSecret>(
    `SELECT ${USER_COLUMNS}, password_hash AS "passwordHash"
       FROM users
      WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

export async function insertUser(
  input: { email: string; passwordHash: string; displayName: string },
  db: Queryable = pool,
): Promise<UserRecord> {
  const { rows } = await db.query<UserRecord>(
    `INSERT INTO users (email, password_hash, display_name)
     VALUES ($1, $2, $3)
     RETURNING ${USER_COLUMNS}`,
    [input.email, input.passwordHash, input.displayName],
  );
  return rows[0]!;
}

export async function updateUserProfile(
  userId: string,
  input: { displayName: string },
  db: Queryable = pool,
): Promise<UserRecord | null> {
  const { rows } = await db.query<UserRecord>(
    `UPDATE users SET display_name = $2 WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [userId, input.displayName],
  );
  return rows[0] ?? null;
}

export async function updateUserPassword(
  userId: string,
  passwordHash: string,
  db: Queryable = pool,
): Promise<number> {
  // Bumping token_version invalidates every outstanding access token.
  const { rows } = await db.query<{ tokenVersion: number }>(
    `UPDATE users
        SET password_hash = $2, token_version = token_version + 1
      WHERE id = $1
      RETURNING token_version AS "tokenVersion"`,
    [userId, passwordHash],
  );
  return rows[0]!.tokenVersion;
}

// --------------------------------------------------------------------------
// Refresh tokens
// --------------------------------------------------------------------------

export async function insertRefreshToken(
  input: {
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ipAddress?: string | null;
  },
  db: Queryable = pool,
): Promise<RefreshTokenRecord> {
  const { rows } = await db.query<RefreshTokenRecord>(
    `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, user_id AS "userId", family_id AS "familyId",
               expires_at AS "expiresAt", revoked_at AS "revokedAt"`,
    [
      input.userId,
      input.familyId,
      input.tokenHash,
      input.expiresAt,
      input.userAgent ?? null,
      // `inet` rejects malformed values; store NULL rather than fail the login.
      isProbablyIp(input.ipAddress) ? input.ipAddress : null,
    ],
  );
  return rows[0]!;
}

export async function findRefreshTokenByHash(
  tokenHash: string,
  db: Queryable = pool,
): Promise<RefreshTokenRecord | null> {
  const { rows } = await db.query<RefreshTokenRecord>(
    `SELECT id, user_id AS "userId", family_id AS "familyId",
            expires_at AS "expiresAt", revoked_at AS "revokedAt"
       FROM refresh_tokens
      WHERE token_hash = $1`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

/**
 * Atomically consumes a refresh token.
 *
 * The `revoked_at IS NULL` predicate inside the UPDATE is what makes rotation
 * safe under concurrency: two simultaneous refreshes with the same token race
 * on the same row and exactly one wins. The loser sees zero rows and is treated
 * as a replay.
 */
export async function consumeRefreshToken(
  tokenHash: string,
  db: PoolClient,
): Promise<RefreshTokenRecord | null> {
  const { rows } = await db.query<RefreshTokenRecord>(
    `UPDATE refresh_tokens
        SET revoked_at = now(), revoked_reason = 'rotated'
      WHERE token_hash = $1
        AND revoked_at IS NULL
        AND expires_at > now()
      RETURNING id, user_id AS "userId", family_id AS "familyId",
                expires_at AS "expiresAt", revoked_at AS "revokedAt"`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function linkReplacement(
  previousId: string,
  replacementId: string,
  db: Queryable = pool,
): Promise<void> {
  await db.query(`UPDATE refresh_tokens SET replaced_by_id = $2 WHERE id = $1`, [
    previousId,
    replacementId,
  ]);
}

/** Kills an entire session lineage — used on refresh-token reuse detection. */
export async function revokeFamily(
  familyId: string,
  reason: string,
  db: Queryable = pool,
): Promise<number> {
  const result = await db.query(
    `UPDATE refresh_tokens
        SET revoked_at = now(), revoked_reason = $2
      WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
  return result.rowCount ?? 0;
}

export async function revokeAllForUser(
  userId: string,
  reason: string,
  db: Queryable = pool,
): Promise<number> {
  const result = await db.query(
    `UPDATE refresh_tokens
        SET revoked_at = now(), revoked_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
  return result.rowCount ?? 0;
}

/** Housekeeping: drop rows that can no longer authenticate anyone. */
export async function deleteExpiredRefreshTokens(db: Queryable = pool): Promise<number> {
  const result = await db.query(
    `DELETE FROM refresh_tokens
      WHERE expires_at < now() - interval '7 days'
         OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')`,
  );
  return result.rowCount ?? 0;
}

function isProbablyIp(value: string | null | undefined): value is string {
  if (!value) return false;
  return /^[0-9a-fA-F:.]+$/.test(value) && value.length <= 45;
}
