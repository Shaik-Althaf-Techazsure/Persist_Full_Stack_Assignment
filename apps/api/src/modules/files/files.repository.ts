import type { PoolClient } from 'pg';
import { pool, type Queryable } from '../../db/pool.js';
import type { FileRecord, FileVisibility, ListFilesQuery } from './files.types.js';

/**
 * File data access.
 *
 * Authorization invariant: every owner-scoped query carries `owner_id = $n` in
 * its WHERE clause. Ownership is enforced by the query itself rather than by a
 * check the caller might forget, so a missing guard becomes "0 rows" instead of
 * "someone else's file".
 */

const COLUMNS = `
  id,
  owner_id            AS "ownerId",
  storage_driver      AS "storageDriver",
  storage_key         AS "storageKey",
  original_name       AS "originalName",
  extension,
  mime_type           AS "mimeType",
  size_bytes          AS "sizeBytes",
  checksum_sha256     AS "checksumSha256",
  visibility,
  public_slug         AS "publicSlug",
  public_expires_at   AS "publicExpiresAt",
  status,
  download_count      AS "downloadCount",
  last_downloaded_at  AS "lastDownloadedAt",
  created_at          AS "createdAt",
  updated_at          AS "updatedAt"
`;

export interface InsertFileInput {
  ownerId: string;
  storageDriver: string;
  storageKey: string;
  originalName: string;
  extension: string | null;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  visibility: FileVisibility;
  publicSlug: string | null;
}

export async function insertFile(input: InsertFileInput, db: Queryable = pool): Promise<FileRecord> {
  const { rows } = await db.query<FileRecord>(
    `INSERT INTO files (
       owner_id, storage_driver, storage_key, original_name, extension,
       mime_type, size_bytes, checksum_sha256, visibility, public_slug, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ready')
     RETURNING ${COLUMNS}`,
    [
      input.ownerId,
      input.storageDriver,
      input.storageKey,
      input.originalName,
      input.extension,
      input.mimeType,
      input.sizeBytes,
      input.checksumSha256,
      input.visibility,
      input.publicSlug,
    ],
  );
  return rows[0]!;
}

export async function findByIdForOwner(
  id: string,
  ownerId: string,
  db: Queryable = pool,
): Promise<FileRecord | null> {
  const { rows } = await db.query<FileRecord>(
    `SELECT ${COLUMNS} FROM files WHERE id = $1 AND owner_id = $2`,
    [id, ownerId],
  );
  return rows[0] ?? null;
}

/**
 * Looks up a file by its public slug.
 *
 * Expiry is evaluated in SQL so an expired link behaves exactly like a
 * non-existent one — the caller cannot forget the check, and the response is
 * identical either way, which avoids leaking that a slug was once valid.
 */
export async function findPublicBySlug(
  slug: string,
  db: Queryable = pool,
): Promise<FileRecord | null> {
  const { rows } = await db.query<FileRecord>(
    `SELECT ${COLUMNS}
       FROM files
      WHERE public_slug = $1
        AND visibility = 'public'
        AND status = 'ready'
        AND (public_expires_at IS NULL OR public_expires_at > now())`,
    [slug],
  );
  return rows[0] ?? null;
}

const SORT_COLUMNS = {
  createdAt: 'created_at',
  name: 'lower(original_name)',
  size: 'size_bytes',
} as const;

export interface ListResult {
  items: FileRecord[];
  total: number;
}

/**
 * Lists a user's files with filtering and offset pagination.
 *
 * The sort column is chosen from a fixed map rather than interpolated from the
 * request, so `sort` can never become an injection vector; only the values are
 * parameterised.
 */
export async function listForOwner(
  ownerId: string,
  query: ListFilesQuery & { offset: number },
  db: Queryable = pool,
): Promise<ListResult> {
  const conditions = ['owner_id = $1', "status = 'ready'"];
  const params: unknown[] = [ownerId];

  if (query.search) {
    params.push(`%${escapeLike(query.search)}%`);
    conditions.push(`original_name ILIKE $${params.length} ESCAPE '\\'`);
  }
  if (query.visibility) {
    params.push(query.visibility);
    conditions.push(`visibility = $${params.length}`);
  }

  const where = conditions.join(' AND ');
  const sortColumn = SORT_COLUMNS[query.sort];
  const direction = query.order === 'asc' ? 'ASC' : 'DESC';

  params.push(query.limit, query.offset);
  const limitParam = `$${params.length - 1}`;
  const offsetParam = `$${params.length}`;

  const [items, total] = await Promise.all([
    db.query<FileRecord>(
      `SELECT ${COLUMNS}
         FROM files
        WHERE ${where}
        ORDER BY ${sortColumn} ${direction}, id ${direction}
        LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params,
    ),
    db.query<{ count: number }>(
      `SELECT count(*)::bigint AS count FROM files WHERE ${where}`,
      params.slice(0, params.length - 2),
    ),
  ]);

  return { items: items.rows, total: total.rows[0]?.count ?? 0 };
}

export interface UpdateFileInput {
  originalName?: string;
  extension?: string | null;
  visibility?: FileVisibility;
  publicSlug?: string | null;
  publicExpiresAt?: Date | null;
}

/** Partial update; only the supplied fields are written. */
export async function updateFile(
  id: string,
  ownerId: string,
  input: UpdateFileInput,
  db: Queryable = pool,
): Promise<FileRecord | null> {
  const assignments: string[] = [];
  const params: unknown[] = [id, ownerId];

  const push = (column: string, value: unknown) => {
    params.push(value);
    assignments.push(`${column} = $${params.length}`);
  };

  if (input.originalName !== undefined) push('original_name', input.originalName);
  if (input.extension !== undefined) push('extension', input.extension);
  if (input.visibility !== undefined) push('visibility', input.visibility);
  if (input.publicSlug !== undefined) push('public_slug', input.publicSlug);
  if (input.publicExpiresAt !== undefined) push('public_expires_at', input.publicExpiresAt);

  if (assignments.length === 0) return findByIdForOwner(id, ownerId, db);

  const { rows } = await db.query<FileRecord>(
    `UPDATE files SET ${assignments.join(', ')}
      WHERE id = $1 AND owner_id = $2
      RETURNING ${COLUMNS}`,
    params,
  );
  return rows[0] ?? null;
}

export async function deleteFile(
  id: string,
  ownerId: string,
  db: PoolClient,
): Promise<FileRecord | null> {
  const { rows } = await db.query<FileRecord>(
    `DELETE FROM files WHERE id = $1 AND owner_id = $2 RETURNING ${COLUMNS}`,
    [id, ownerId],
  );
  return rows[0] ?? null;
}

/**
 * Adjusts the cached quota counter.
 *
 * `SELECT ... FOR UPDATE` serialises concurrent uploads by the same user, which
 * is what stops two simultaneous requests from each seeing the pre-upload usage
 * and both slipping under the quota. The CHECK constraint on the column is the
 * backstop if this is ever bypassed.
 */
export async function addStorageUsage(
  userId: string,
  delta: number,
  quotaBytes: number,
  db: PoolClient,
): Promise<{ ok: boolean; usedBytes: number }> {
  const { rows } = await db.query<{ storageUsedBytes: number }>(
    `SELECT storage_used_bytes AS "storageUsedBytes" FROM users WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  const current = rows[0]?.storageUsedBytes ?? 0;
  const next = current + delta;

  if (delta > 0 && next > quotaBytes) {
    return { ok: false, usedBytes: current };
  }

  const updated = await db.query<{ storageUsedBytes: number }>(
    `UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes + $2) WHERE id = $1
     RETURNING storage_used_bytes AS "storageUsedBytes"`,
    [userId, delta],
  );
  return { ok: true, usedBytes: updated.rows[0]?.storageUsedBytes ?? next };
}

/** Download counters are advisory, so this is fire-and-forget and never blocks a response. */
export async function recordDownload(id: string, db: Queryable = pool): Promise<void> {
  await db.query(
    `UPDATE files SET download_count = download_count + 1, last_downloaded_at = now() WHERE id = $1`,
    [id],
  );
}

export async function enqueueOrphanedObject(
  input: { storageDriver: string; storageKey: string; error?: string },
  db: Queryable = pool,
): Promise<void> {
  await db.query(
    `INSERT INTO storage_gc_queue (storage_driver, storage_key, last_error)
     VALUES ($1, $2, $3)
     ON CONFLICT (storage_driver, storage_key) DO NOTHING`,
    [input.storageDriver, input.storageKey, input.error ?? null],
  );
}

export async function claimGcBatch(
  limit: number,
  db: Queryable = pool,
): Promise<Array<{ id: string; storageDriver: string; storageKey: string; attempts: number }>> {
  // SKIP LOCKED lets several replicas sweep the queue without contending.
  const { rows } = await db.query<{
    id: string;
    storageDriver: string;
    storageKey: string;
    attempts: number;
  }>(
    `WITH claimed AS (
       SELECT id FROM storage_gc_queue
        WHERE next_attempt_at <= now()
        ORDER BY next_attempt_at
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE storage_gc_queue q
        SET attempts = q.attempts + 1,
            next_attempt_at = now() + (interval '1 minute' * power(2, LEAST(q.attempts, 8)))
       FROM claimed
      WHERE q.id = claimed.id
      RETURNING q.id, q.storage_driver AS "storageDriver",
                q.storage_key AS "storageKey", q.attempts`,
    [limit],
  );
  return rows;
}

export async function resolveGcEntry(id: string, db: Queryable = pool): Promise<void> {
  await db.query(`DELETE FROM storage_gc_queue WHERE id = $1`, [id]);
}

export async function failGcEntry(id: string, error: string, db: Queryable = pool): Promise<void> {
  await db.query(`UPDATE storage_gc_queue SET last_error = $2 WHERE id = $1`, [id, error.slice(0, 500)]);
}

/** Escapes LIKE wildcards so a search for "100%" does not match everything. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}
