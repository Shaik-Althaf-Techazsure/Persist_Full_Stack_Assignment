import type { Request, Response } from 'express';
import busboy from 'busboy';
import { pipeline } from 'node:stream/promises';
import { env } from '../../config/env.js';
import { AppError, badRequest, isAppError, payloadTooLarge } from '../../lib/errors.js';
import { applyUntrustedContentHeaders, contentDisposition, routeParam } from '../../lib/http.js';
import {
  assertIfMatch,
  contentETag,
  handleIfNoneMatch,
  resourceETag,
} from '../../lib/conditional.js';
import { validatedQuery } from '../../lib/validate.js';
import { logger } from '../../lib/logger.js';
import * as service from './files.service.js';
import { drain } from './upload.stream.js';
import { uploadFieldsSchema, type ListFilesQueryInput } from './files.schemas.js';
import type { ByteRange } from '../../storage/types.js';
import type { FileRecord } from './files.types.js';

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/**
 * Multipart upload handler.
 *
 * Busboy is used directly instead of a helper like multer so the file stream
 * can be handed to the service untouched: no temp file on disk, no buffer in
 * memory. Fields are read before the file part (browsers send them in DOM
 * order, and the client is written to put `visibility` first), and the stream
 * is consumed exactly once.
 */
export async function upload(req: Request, res: Response): Promise<void> {
  const contentType = req.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Uploads must be sent as multipart/form-data.',
    );
  }

  // Fail fast on a declared length we already know we will refuse, so the
  // client is not asked to push 5 GB across the wire before hearing "no".
  const declaredLength = Number.parseInt(req.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > env.MAX_FILE_SIZE_BYTES * 1.05) {
    throw payloadTooLarge(
      `File exceeds the maximum upload size of ${service.formatBytes(env.MAX_FILE_SIZE_BYTES)}.`,
      { limitBytes: env.MAX_FILE_SIZE_BYTES },
    );
  }

  const bb = busboy({
    headers: req.headers,
    // Busboy defaults part parameters to latin1, which turns a UTF-8 filename
    // like "rapport-été.txt" into "rapport-Ã©tÃ©.txt". Browsers send UTF-8
    // here, so decode it as such.
    defParamCharset: 'utf8',
    limits: {
      files: 1,
      fields: 5,
      fieldSize: 1024,
      // One byte above the real limit, deliberately. Busboy's fileSize is
      // exclusive, so passing the limit itself would reject a file of exactly
      // the advertised maximum. MeasuredStream is the authoritative check and
      // treats the limit as inclusive; busboy stays a one-byte-later backstop.
      fileSize: env.MAX_FILE_SIZE_BYTES + 1,
      // Guards against a multipart bomb with an enormous header block.
      headerPairs: 100,
    },
  });

  const fields: Record<string, string> = {};
  const controller = new AbortController();

  const result = await new Promise<Awaited<ReturnType<typeof service.uploadFile>>>(
    (resolve, reject) => {
      let handled = false;
      let uploadPromise: Promise<unknown> | null = null;

      const fail = (error: unknown) => {
        if (handled) return;
        handled = true;
        controller.abort();
        req.unpipe(bb);
        reject(error);
      };

      bb.on('field', (name, value) => {
        if (Object.keys(fields).length < 5) fields[name] = value;
      });

      bb.on('file', (fieldname, stream, info) => {
        if (fieldname !== 'file') {
          // Unknown part: consume it so the connection is not left half-read.
          drain(stream);
          return;
        }
        if (handled || uploadPromise) {
          drain(stream);
          return;
        }
        if (!info.filename) {
          drain(stream);
          fail(badRequest('The uploaded part is missing a filename.'));
          return;
        }

        const parsedFields = uploadFieldsSchema.safeParse(fields);
        const visibility = parsedFields.success ? parsedFields.data.visibility : 'private';

        // Busboy's own fileSize limit fires before ours; translate it into the
        // same 413 the streaming limiter would produce.
        stream.on('limit', () => {
          stream.destroy(
            payloadTooLarge(
              `File exceeds the maximum upload size of ${service.formatBytes(
                env.MAX_FILE_SIZE_BYTES,
              )}.`,
              { limitBytes: env.MAX_FILE_SIZE_BYTES },
            ),
          );
        });

        uploadPromise = service
          .uploadFile({
            ownerId: req.user!.id,
            filename: info.filename,
            declaredMime: info.mimeType,
            stream,
            visibility,
            signal: controller.signal,
          })
          .then((dto) => {
            if (!handled) {
              handled = true;
              resolve(dto);
            }
          })
          .catch(fail);
      });

      bb.on('filesLimit', () => fail(badRequest('Only one file may be uploaded per request.')));
      bb.on('fieldsLimit', () => fail(badRequest('Too many form fields.')));
      bb.on('error', (error) => {
        // A busboy parse failure ("Malformed part header", "Unexpected end of
        // form") means the client sent a body we cannot read. That is a 400,
        // not a server fault, and the raw parser message is not echoed back.
        fail(isAppError(error) ? error : badRequest('The multipart request body is malformed.'));
      });

      bb.on('close', () => {
        if (!uploadPromise && !handled) {
          fail(badRequest('No file part named "file" was present in the request.'));
        }
      });

      // The client hung up. No response will reach anyone, but the promise
      // must settle so the storage write is aborted and nothing is left behind.
      req.on('aborted', () => fail(badRequest('The client aborted the upload.')));

      req.pipe(bb);
    },
  );

  // 201 responses name the created resource in `Location`, so a client never
  // has to reconstruct the URI from the body.
  res.status(201)
    .location(`${env.PUBLIC_BASE_PATH}/api/v1/files/${result.id}`)
    .set('ETag', resourceETag(result.id, new Date(result.updatedAt)))
    .json({ data: result });
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListFilesQueryInput>(req);
  const result = await service.listFiles(req.user!.id, query);

  // Collection-level hypermedia: next/previous are computed here rather than
  // left for the client to assemble from page arithmetic.
  const { limit, offset, total } = result.pagination;
  const pageLink = (nextOffset: number) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query as Record<string, unknown>)) {
      if (key !== 'offset' && key !== 'page' && value !== undefined) {
        params.set(key, String(value));
      }
    }
    params.set('offset', String(nextOffset));
    params.set('limit', String(limit));
    return {
      href: `${env.PUBLIC_BASE_PATH}/api/v1/files?${params.toString()}`,
      method: 'GET' as const,
    };
  };

  res.json({
    data: result.items,
    pagination: result.pagination,
    links: {
      self: pageLink(offset),
      ...(offset + limit < total ? { next: pageLink(offset + limit) } : {}),
      ...(offset > 0 ? { prev: pageLink(Math.max(0, offset - limit)) } : {}),
    },
  });
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const record = await service.resolveOwnedFile(routeParam(req.params, 'id'), req.user!.id);
  const etag = resourceETag(record.id, record.updatedAt);

  // A client holding an unchanged copy gets 304 and no body.
  if (handleIfNoneMatch(req, res, etag)) return;

  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, must-revalidate');
  res.json({ data: service.toFileDto(record) });
}

export async function update(req: Request, res: Response): Promise<void> {
  const id = routeParam(req.params, 'id');
  const current = await service.resolveOwnedFile(id, req.user!.id);

  // Optional optimistic concurrency: a client that sends If-Match cannot
  // clobber a change someone else made since it last read the resource.
  assertIfMatch(req, resourceETag(current.id, current.updatedAt));

  const file = await service.updateFile(id, req.user!.id, req.body);
  res.setHeader('ETag', resourceETag(file.id, new Date(file.updatedAt)));
  res.json({ data: file });
}

export async function rotateShare(req: Request, res: Response): Promise<void> {
  const id = routeParam(req.params, 'id');
  const current = await service.resolveOwnedFile(id, req.user!.id);
  assertIfMatch(req, resourceETag(current.id, current.updatedAt));

  const file = await service.rotateShareLink(id, req.user!.id);
  res.setHeader('ETag', resourceETag(file.id, new Date(file.updatedAt)));
  res.json({ data: file });
}

export async function remove(req: Request, res: Response): Promise<void> {
  const id = routeParam(req.params, 'id');
  const current = await service.resolveOwnedFile(id, req.user!.id);
  assertIfMatch(req, resourceETag(current.id, current.updatedAt));

  await service.deleteFile(id, req.user!.id);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------

/**
 * Parses a single-range `Range` header.
 *
 * Only one range is supported; multipart/byteranges buys nothing for the media
 * seeking and resumable-download cases that matter here, and a multi-range
 * request is answered with the full body, which is a valid response.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null; // e.g. multi-range: ignore and serve the whole body

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return 'invalid';

  let start: number;
  let end: number;

  if (rawStart === '') {
    // Suffix form: `bytes=-500` means the final 500 bytes.
    const suffixLength = Number.parseInt(rawEnd!, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number.parseInt(rawStart!, 10);
    end = rawEnd === '' ? size - 1 : Number.parseInt(rawEnd!, 10);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid';
  if (start > end || start >= size || start < 0) return 'invalid';

  return { start, end: Math.min(end, size - 1) };
}

async function streamDownload(req: Request, res: Response, file: FileRecord): Promise<void> {
  // With an object store the bytes should never touch this process: hand the
  // client a short-lived presigned URL and let it fetch directly from S3.
  const signedUrl = await service.getSignedDownloadUrl(file);
  if (signedUrl) {
    service.trackDownload(file.id);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, signedUrl);
    return;
  }

  // The content hash is a natural strong validator, so a re-download of an
  // unchanged file costs one round trip instead of the whole body.
  const etag = contentETag(file.checksumSha256);
  if (!req.get('range') && handleIfNoneMatch(req, res, etag)) return;

  const range = parseRange(req.get('range'), file.sizeBytes);
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${file.sizeBytes}`);
    throw new AppError(416, 'RANGE_NOT_SATISFIABLE', 'The requested byte range cannot be satisfied.');
  }

  const target = await service.openDownload(file, range ?? undefined);

  applyUntrustedContentHeaders(res);
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', contentDisposition(file.originalName));
  res.setHeader('Content-Length', String(target.contentLength));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  // Strong validator so conditional and resumed requests behave correctly.
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', file.updatedAt.toUTCString());

  if (target.contentRange) {
    res.status(206).setHeader('Content-Range', target.contentRange);
  }

  if (req.method === 'HEAD') {
    target.stream.destroy();
    res.end();
    return;
  }

  service.trackDownload(file.id);

  try {
    // `pipeline` propagates client disconnects back to the source stream, so a
    // cancelled download stops reading from disk/S3 instead of leaking a handle.
    await pipeline(target.stream, res);
  } catch (error) {
    if (isClientDisconnect(error)) {
      logger.debug({ fileId: file.id }, 'Client disconnected during download');
      return;
    }
    throw error;
  }
}

export async function download(req: Request, res: Response): Promise<void> {
  const file = await service.resolveOwnedFile(routeParam(req.params, 'id'), req.user!.id);
  await streamDownload(req, res, file);
}

export async function publicMetadata(req: Request, res: Response): Promise<void> {
  const file = await service.resolvePublicFile(routeParam(req.params, 'slug'));
  // Never cached: a share link can be revoked at any moment, and a stale
  // positive answer would keep a revoked file visible.
  res.setHeader('Cache-Control', 'no-store');
  res.json({ data: service.toPublicFileDto(file) });
}

export async function publicDownload(req: Request, res: Response): Promise<void> {
  const file = await service.resolvePublicFile(routeParam(req.params, 'slug'));
  await streamDownload(req, res, file);
}

function isClientDisconnect(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'EPIPE' || code === 'ECONNRESET';
}
