import type { Response } from 'express';

/** Milliseconds → seconds, for cookie/Cache-Control maths. */
export const seconds = (ms: number) => Math.floor(ms / 1000);

/**
 * Marks a response as containing user-supplied bytes.
 *
 * Downloads are the one place where an attacker controls the response body, so
 * they get the strictest possible handling: no sniffing, no framing, no caching
 * by shared proxies, and a sandbox CSP that neutralises active content even if
 * a browser ignores the disposition header.
 */
export function applyUntrustedContentHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

/**
 * RFC 6266 / RFC 5987 Content-Disposition with a US-ASCII fallback plus a
 * UTF-8 `filename*` parameter, so non-Latin filenames survive the round trip.
 */
export function contentDisposition(filename: string, type: 'attachment' | 'inline' = 'attachment'): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Reads a route parameter as a string.
 *
 * Express 5 types `req.params` values as `string | string[]` to accommodate
 * repeated wildcard segments. Every parameter in this API is a single segment
 * validated by a Zod schema before the handler runs, so this narrows once in a
 * single place instead of casting at each call site.
 */
export function routeParam(
  params: Record<string, string | string[] | undefined>,
  name: string,
): string {
  const value = params[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  // Unreachable for validated routes; throwing beats silently passing `undefined`
  // into a database query.
  throw new Error(`Route parameter "${name}" is missing`);
}
