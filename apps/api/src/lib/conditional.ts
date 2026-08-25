import type { Request, Response } from 'express';
import { AppError } from './errors.js';

/**
 * HTTP conditional requests: caching and optimistic concurrency.
 *
 * Two distinct jobs share one mechanism:
 *
 *  - `If-None-Match` on a GET lets a client re-validate a cached copy. A match
 *    means "you already have this" and returns 304 with no body, which for a
 *    200 MB download is the difference between a byte and 200 MB.
 *  - `If-Match` on a PATCH/DELETE gives optimistic concurrency. Two clients
 *    editing the same file cannot silently overwrite each other: the second
 *    request presents a stale validator and gets 412 instead of clobbering.
 */

/**
 * Strong validator for a stored file's *bytes*. The content hash is exactly
 * what an ETag is supposed to be, so no derivation is needed.
 */
export function contentETag(checksumSha256: string): string {
  return `"${checksumSha256}"`;
}

/**
 * Validator for a file's *metadata* (name, visibility, share state, counters).
 *
 * Strong, not weak, and deliberately so: `If-Match` requires the strong
 * comparison function (RFC 9110 §13.1.1), so a weak validator could never
 * satisfy a conditional write and optimistic concurrency would be impossible.
 * Strength is justified here because `updated_at` is bumped by a trigger on
 * every write to the row — including the download counter — so a given
 * (id, updatedAt) pair always renders the same bytes.
 */
export function resourceETag(id: string, updatedAt: Date): string {
  return `"${id}-${updatedAt.getTime()}"`;
}

/** Splits an `If-Match` / `If-None-Match` header into its individual validators. */
function parseValidators(header: string): string[] {
  return header
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Weak comparison (RFC 9110 §8.8.3.2): `W/"x"` and `"x"` match. Correct for
 * `If-None-Match`, which only asks whether the client already has an equivalent
 * representation.
 */
function weaklyMatches(candidate: string, etag: string): boolean {
  const strip = (value: string) => value.replace(/^W\//, '');
  return strip(candidate) === strip(etag);
}

/**
 * Strong comparison: a weak validator never satisfies `If-Match`, because
 * "equivalent" is not good enough when the answer decides whether a write lands.
 */
function stronglyMatches(candidate: string, etag: string): boolean {
  return !candidate.startsWith('W/') && !etag.startsWith('W/') && candidate === etag;
}

/**
 * Handles `If-None-Match` on a read. Returns true when a 304 was sent and the
 * caller should stop.
 */
export function handleIfNoneMatch(req: Request, res: Response, etag: string): boolean {
  const header = req.get('if-none-match');
  if (!header) return false;

  const matched =
    header.trim() === '*' || parseValidators(header).some((v) => weaklyMatches(v, etag));
  if (!matched) return false;

  // RFC 9110: a 304 carries the validators the client would have received, and
  // no body.
  res.setHeader('ETag', etag);
  res.status(304).end();
  return true;
}

/**
 * Enforces `If-Match` on a write. The header is optional — omitting it means
 * "last write wins", which is the right default for a single-user dashboard —
 * but a client that supplies it gets a hard guarantee.
 */
export function assertIfMatch(req: Request, etag: string): void {
  const header = req.get('if-match');
  if (!header) return;

  const matched =
    header.trim() === '*' || parseValidators(header).some((v) => stronglyMatches(v, etag));

  if (!matched) {
    throw new AppError(
      412,
      'PRECONDITION_FAILED',
      'The resource has changed since you last read it. Re-read it and retry.',
    );
  }
}
