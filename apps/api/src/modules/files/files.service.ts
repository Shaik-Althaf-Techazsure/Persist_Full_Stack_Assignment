import type { Readable } from 'node:stream';
import { env } from '../../config/env.js';
import { withTransaction } from '../../db/pool.js';
import { AppError, isAppError, notFound, payloadTooLarge } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { newPublicSlug } from '../../lib/ids.js';
import { getStorage, buildStorageKey } from '../../storage/index.js';
import { ObjectNotFoundError, type ByteRange } from '../../storage/types.js';
import { sanitizeFilename } from '../../security/filename.js';
import { DETECTION_BYTES, inspectUpload } from '../../security/contentType.js';
import { FileTooLargeError, MeasuredStream, peekHead, drain } from './upload.stream.js';
import * as repo from './files.repository.js';
import type { FileDto, FileRecord, ListFilesQuery, PublicFileDto } from './files.types.js';

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

export function toFileDto(file: FileRecord): FileDto {
  return {
    id: file.id,
    name: file.originalName,
    extension: file.extension,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    checksumSha256: file.checksumSha256,
    visibility: file.visibility,
    shareUrl:
      file.visibility === 'public' && file.publicSlug
        ? `${env.PUBLIC_WEB_ORIGIN}/s/${file.publicSlug}`
        : null,
    publicExpiresAt: file.publicExpiresAt?.toISOString() ?? null,
    downloadCount: file.downloadCount,
    lastDownloadedAt: file.lastDownloadedAt?.toISOString() ?? null,
    createdAt: file.createdAt.toISOString(),
    updatedAt: file.updatedAt.toISOString(),
    links: buildLinks(file),
  };
}

/**
 * Hypermedia controls.
 *
 * Each link names the relation, the URI, and the method to use, so a client can
 * discover what it may do next without hard-coding the URI scheme. The set
 * varies with the resource's state — a private file offers `share`, a public
 * one offers `rotate-share` and `unshare` — which is the point of "hypertext as
 * the engine of application state".
 */
function buildLinks(file: FileRecord): FileDto['links'] {
  const base = `${env.PUBLIC_BASE_PATH}/api/v1/files/${file.id}`;
  const links: FileDto['links'] = {
    self: { href: base, method: 'GET' },
    download: { href: `${base}/download`, method: 'GET' },
    update: { href: base, method: 'PATCH' },
    delete: { href: base, method: 'DELETE' },
  };

  if (file.visibility === 'public' && file.publicSlug) {
    links.share = {
      href: `${env.PUBLIC_BASE_PATH}/api/v1/public/files/${file.publicSlug}`,
      method: 'GET',
    };
    links['rotate-share'] = { href: `${base}/share/rotate`, method: 'POST' };
  }

  return links;
}

/**
 * Applies a `?fields=` projection.
 *
 * The field names were already validated against `PROJECTABLE_FIELDS` by the
 * request schema, so this only has to pick keys — it can never surface a column
 * that is not meant to leave the server.
 */
export function projectFile(dto: FileDto, fields?: readonly string[]): Partial<FileDto> {
  if (!fields || fields.length === 0) return dto;
  const result: Record<string, unknown> = {};
  const source = dto as unknown as Record<string, unknown>;
  for (const field of fields) result[field] = source[field];
  return result as Partial<FileDto>;
}

/** Anonymous view: only what a share-link visitor needs, nothing more. */
export function toPublicFileDto(file: FileRecord): PublicFileDto {
  return {
    name: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    createdAt: file.createdAt.toISOString(),
    expiresAt: file.publicExpiresAt?.toISOString() ?? null,
    links: {
      download: {
        href: `${env.PUBLIC_BASE_PATH}/api/v1/public/files/${file.publicSlug}/download`,
        method: 'GET',
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export interface UploadInput {
  ownerId: string;
  filename: string;
  declaredMime: string | undefined;
  stream: Readable;
  visibility: 'private' | 'public';
  signal?: AbortSignal;
}

/**
 * Persists one uploaded file.
 *
 * Ordering is deliberate — validate, then store bytes, then commit metadata:
 *
 *  1. The filename is sanitised and the head of the stream is inspected, so a
 *     rejected file never reaches storage at all.
 *  2. Bytes stream through a hashing/size-limiting transform straight into the
 *     storage driver. Nothing is buffered; the size limit trips on real bytes
 *     written, not on a client-supplied Content-Length.
 *  3. The metadata row and the quota counter are written in one transaction.
 *     If the quota check fails there, the already-written object is removed.
 *
 * The failure mode this ordering avoids is a database row pointing at bytes
 * that were never stored — a file the user can see but never download.
 */
export async function uploadFile(input: UploadInput): Promise<FileDto> {
  const storage = getStorage();
  const { name, extension } = sanitizeFilename(input.filename);

  const { head, stream } = await peekHead(input.stream, DETECTION_BYTES);
  const inspection = await inspectUpload({
    head,
    declaredMime: input.declaredMime,
    filename: name,
    extension,
  });

  if (!inspection.ok) {
    drain(stream);
    throw new AppError(415, 'FILE_TYPE_REJECTED', inspection.reason);
  }
  if (inspection.neutralized) {
    logger.info({ filename: name }, 'Active content stored as octet-stream');
  }
  if (inspection.declaredMismatch) {
    logger.warn(
      { filename: name, declared: input.declaredMime, actual: inspection.mimeType },
      'Declared content type contradicts the file signature; trusting the bytes',
    );
  }

  const storageKey = buildStorageKey(input.ownerId);
  const measured = new MeasuredStream(env.MAX_FILE_SIZE_BYTES);
  // Surface a stream failure on the pipe target as well, so the storage driver
  // aborts instead of waiting on a source that will never produce more data.
  stream.on('error', (error) => measured.destroy(error));
  stream.pipe(measured);

  try {
    await storage.put({
      key: storageKey,
      body: measured,
      contentType: inspection.mimeType,
      filename: name,
      signal: input.signal,
    });
  } catch (error) {
    // Never leave a partial object behind after a failed write.
    await storage.delete(storageKey).catch((cleanupError) => {
      logger.warn({ err: cleanupError, storageKey }, 'Failed to clean up partial upload');
      void repo.enqueueOrphanedObject({
        storageDriver: storage.name,
        storageKey,
        error: 'partial-upload-cleanup-failed',
      });
    });

    if (error instanceof FileTooLargeError) {
      throw payloadTooLarge(
        `File exceeds the maximum upload size of ${formatBytes(env.MAX_FILE_SIZE_BYTES)}.`,
        { limitBytes: env.MAX_FILE_SIZE_BYTES },
      );
    }
    // Errors raised by the transport layer — busboy's own size limit, a client
    // abort — arrive here already classified. Re-throw them unchanged instead
    // of flattening a deliberate 413 into an opaque 500.
    if (isAppError(error)) throw error;
    throw new AppError(500, 'STORAGE_ERROR', 'Failed to store the uploaded file.', { cause: error });
  }

  const sizeBytes = measured.byteLength;
  const checksum = measured.digest();

  if (sizeBytes === 0) {
    await storage.delete(storageKey).catch(() => undefined);
    throw new AppError(400, 'BAD_REQUEST', 'The uploaded file is empty.');
  }

  try {
    const record = await withTransaction(async (tx) => {
      const quota = await repo.addStorageUsage(
        input.ownerId,
        sizeBytes,
        env.USER_STORAGE_QUOTA_BYTES,
        tx,
      );
      if (!quota.ok) {
        throw new AppError(
          413,
          'QUOTA_EXCEEDED',
          `Storage quota exceeded. You are using ${formatBytes(quota.usedBytes)} of ${formatBytes(
            env.USER_STORAGE_QUOTA_BYTES,
          )}.`,
          { details: { usedBytes: quota.usedBytes, quotaBytes: env.USER_STORAGE_QUOTA_BYTES } },
        );
      }

      return repo.insertFile(
        {
          ownerId: input.ownerId,
          storageDriver: storage.name,
          storageKey,
          originalName: name,
          extension,
          mimeType: inspection.mimeType,
          sizeBytes,
          checksumSha256: checksum,
          visibility: input.visibility,
          publicSlug: input.visibility === 'public' ? newPublicSlug() : null,
        },
        tx,
      );
    });

    logger.info(
      { fileId: record.id, ownerId: input.ownerId, sizeBytes, mimeType: inspection.mimeType },
      'File uploaded',
    );
    return toFileDto(record);
  } catch (error) {
    // Metadata failed to commit — the object is now unreferenced, so remove it.
    await storage.delete(storageKey).catch(async (cleanupError) => {
      logger.error({ err: cleanupError, storageKey }, 'Orphaned object left in storage');
      await repo
        .enqueueOrphanedObject({ storageDriver: storage.name, storageKey, error: 'metadata-failed' })
        .catch(() => undefined);
    });
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface ListPagination {
  page: number;
  limit: number;
  offset: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export async function listFiles(
  ownerId: string,
  query: ListFilesQuery & { resolvedOffset: number; fields?: readonly string[] },
): Promise<{ items: Array<Partial<FileDto>>; pagination: ListPagination }> {
  const offset = query.resolvedOffset;
  const { items, total } = await repo.listForOwner(ownerId, { ...query, offset });

  return {
    items: items.map((file) => projectFile(toFileDto(file), query.fields)),
    pagination: {
      page: Math.floor(offset / query.limit) + 1,
      limit: query.limit,
      offset,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
      hasMore: offset + items.length < total,
    },
  };
}

export async function getFile(id: string, ownerId: string): Promise<FileDto> {
  const file = await repo.findByIdForOwner(id, ownerId);
  // A file owned by someone else is reported as 404, not 403: a 403 would
  // confirm the id exists and let an attacker enumerate the id space.
  if (!file) throw notFound('File not found.');
  return toFileDto(file);
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface UpdateFileInput {
  name?: string;
  visibility?: 'private' | 'public';
  /** ISO timestamp, or null to clear the expiry. */
  expiresAt?: string | null;
}

/**
 * Renames a file and/or changes its share state.
 *
 * Making a file private clears its slug, and making it public again mints a new
 * one. That means a revoked link stays dead: it cannot be resurrected by
 * flipping visibility back on.
 */
export async function updateFile(
  id: string,
  ownerId: string,
  input: UpdateFileInput,
): Promise<FileDto> {
  const existing = await repo.findByIdForOwner(id, ownerId);
  if (!existing) throw notFound('File not found.');

  const patch: repo.UpdateFileInput = {};

  if (input.name !== undefined) {
    const { name, extension } = sanitizeFilename(input.name);
    patch.originalName = name;
    patch.extension = extension;
  }

  if (input.visibility !== undefined && input.visibility !== existing.visibility) {
    patch.visibility = input.visibility;
    if (input.visibility === 'public') {
      patch.publicSlug = newPublicSlug();
    } else {
      patch.publicSlug = null;
      patch.publicExpiresAt = null;
    }
  }

  if (input.expiresAt !== undefined) {
    patch.publicExpiresAt = input.expiresAt === null ? null : new Date(input.expiresAt);
  }

  const updated = await repo.updateFile(id, ownerId, patch);
  if (!updated) throw notFound('File not found.');
  return toFileDto(updated);
}

/** Issues a brand-new share slug, invalidating the previous link immediately. */
export async function rotateShareLink(id: string, ownerId: string): Promise<FileDto> {
  const existing = await repo.findByIdForOwner(id, ownerId);
  if (!existing) throw notFound('File not found.');
  if (existing.visibility !== 'public') {
    throw new AppError(409, 'CONFLICT', 'This file is private and has no share link to rotate.');
  }
  const updated = await repo.updateFile(id, ownerId, { publicSlug: newPublicSlug() });
  return toFileDto(updated!);
}

/**
 * Deletes a file.
 *
 * The row and the quota decrement commit first, then the object is removed. If
 * the object delete fails we do not roll back — the user has been told the file
 * is gone and it must stay gone. The key is queued for the GC sweeper instead,
 * which is the honest resolution of a two-system delete that cannot be atomic.
 */
export async function deleteFile(id: string, ownerId: string): Promise<void> {
  const storage = getStorage();

  const deleted = await withTransaction(async (tx) => {
    const record = await repo.deleteFile(id, ownerId, tx);
    if (!record) return null;
    await repo.addStorageUsage(ownerId, -record.sizeBytes, env.USER_STORAGE_QUOTA_BYTES, tx);
    return record;
  });

  if (!deleted) throw notFound('File not found.');

  try {
    await storage.delete(deleted.storageKey);
  } catch (error) {
    logger.error(
      { err: error, storageKey: deleted.storageKey, fileId: id },
      'Failed to delete stored object; queued for garbage collection',
    );
    await repo
      .enqueueOrphanedObject({
        storageDriver: deleted.storageDriver,
        storageKey: deleted.storageKey,
        error: (error as Error).message,
      })
      .catch(() => undefined);
  }

  logger.info({ fileId: id, ownerId }, 'File deleted');
}

// ---------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------

export interface DownloadTarget {
  file: FileRecord;
  stream: Readable;
  contentLength: number;
  contentRange?: string;
  totalSize: number;
}

export async function resolveOwnedFile(id: string, ownerId: string): Promise<FileRecord> {
  const file = await repo.findByIdForOwner(id, ownerId);
  if (!file) throw notFound('File not found.');
  return file;
}

export async function resolvePublicFile(slug: string): Promise<FileRecord> {
  const file = await repo.findPublicBySlug(slug);
  if (!file) throw notFound('This link is invalid, has expired, or the file is no longer shared.');
  return file;
}

export async function openDownload(file: FileRecord, range?: ByteRange): Promise<DownloadTarget> {
  const storage = getStorage();
  try {
    const object = await storage.get(file.storageKey, range);
    return {
      file,
      stream: object.stream,
      contentLength: object.contentLength,
      contentRange: object.contentRange,
      totalSize: object.totalSize || file.sizeBytes,
    };
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      // Metadata without bytes: real, and worth an alert rather than a silent 404.
      logger.error({ fileId: file.id, storageKey: file.storageKey }, 'Stored object is missing');
      throw new AppError(410, 'NOT_FOUND', 'The stored file is no longer available.');
    }
    throw error;
  }
}

/**
 * Returns a presigned URL when the driver supports offloading the transfer
 * (S3), or null when bytes must be proxied by this process (local disk).
 */
export async function getSignedDownloadUrl(file: FileRecord): Promise<string | null> {
  const storage = getStorage();
  if (!storage.supportsSignedUrls || !storage.getSignedDownloadUrl) return null;
  return storage.getSignedDownloadUrl(file.storageKey, {
    filename: file.originalName,
    contentType: file.mimeType,
    expiresInSeconds: env.S3_SIGNED_URL_TTL_SECONDS,
    disposition: 'attachment',
  });
}

export function trackDownload(fileId: string): void {
  // Counter updates must never delay or fail the download itself.
  void repo.recordDownload(fileId).catch((error) => {
    logger.warn({ err: error, fileId }, 'Failed to record download');
  });
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value % 1 === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
