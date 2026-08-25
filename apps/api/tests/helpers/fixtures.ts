/** Byte fixtures with genuine file signatures, for content-sniffing tests. */

/** A real 1x1 PNG (valid IHDR/IDAT/IEND chunks, not just the magic bytes). */
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

export const PDF_MINIMAL = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
  'utf8',
);

export const GIF_1X1 = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export const HTML_XSS = Buffer.from(
  '<html><body><script>alert(document.domain)</script></body></html>',
  'utf8',
);

export const PLAIN_TEXT = Buffer.from('The quick brown fox jumps over the lazy dog.\n', 'utf8');

/** Deterministic pseudo-random bytes, so checksum assertions are reproducible. */
export function binaryOfSize(bytes: number): Buffer {
  const buf = Buffer.allocUnsafe(bytes);
  let seed = 0x2545f491;
  for (let i = 0; i < bytes; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = seed & 0xff;
  }
  return buf;
}
