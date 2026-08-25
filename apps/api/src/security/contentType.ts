import { fileTypeFromBuffer } from 'file-type';
import { env } from '../config/env.js';
import {
  isActiveContentExtension,
  isBlockedExtension,
  hasBlockedInnerExtension,
} from './filename.js';

/**
 * Upload content policy, following the OWASP File Upload Cheat Sheet.
 *
 * Four checks, deliberately layered, because the cheat sheet is explicit that
 * no single one of them is sufficient on its own:
 *
 *  1. **Extension allowlist** — the primary control. OWASP: "ensure the usage
 *     of business-critical extensions only". A blocklist alone is called out as
 *     insufficient, so the blocklist here is only a backstop that a bad
 *     configuration cannot switch off.
 *  2. **Content-Type check** — treated as a hint, never as evidence. The header
 *     "is provided by the user, and as such cannot be trusted".
 *  3. **File signature check** — magic bytes, which OWASP notes "should not be
 *     used on its own, as bypassing it is pretty common and easy". Here it
 *     decides the *stored* type and must agree with the claimed extension.
 *  4. **Active-content neutralisation** — HTML/SVG are stored and served as
 *     opaque bytes so a stored payload cannot execute.
 *
 * Bytes needed for detection: `file-type` documents 4100 as the minimum buffer
 * covering every signature it knows about.
 */
export const DETECTION_BYTES = 4100;

export const DEFAULT_MIME = 'application/octet-stream';

/**
 * Extensions whose bytes carry no reliable magic number. For these a sniff
 * failure is expected and is not evidence of tampering.
 */
const SIGNATURE_LESS_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log',
  'yml', 'yaml', 'srt', 'vtt', 'ai', 'sketch', 'fig',
]);

/**
 * Container formats that legitimately back several MIME types, so a difference
 * between the sniffed and declared type is not suspicious. ZIP in particular
 * backs docx/xlsx/pptx/odt/epub.
 */
const EQUIVALENT_SIGNATURES: Record<string, readonly string[]> = {
  'application/zip': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation',
    'application/epub+zip',
    'application/x-zip-compressed',
  ],
  'video/mp4': ['audio/mp4', 'application/mp4', 'video/quicktime', 'video/x-m4v'],
  'audio/mpeg': ['audio/mp3'],
  'image/heic': ['image/heif'],
};

/**
 * Extensions the detected signature is allowed to map onto.
 *
 * This is what stops the "rename the payload" trick: a PDF uploaded as
 * `photo.png` sniffs as `application/pdf`, whose permitted extensions do not
 * include `png`, so the mismatch is refused rather than quietly re-typed.
 */
const SIGNATURE_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
  'image/heic': ['heic'],
  'image/bmp': ['bmp'],
  'image/tiff': ['tiff', 'tif'],
  'image/vnd.microsoft.icon': ['ico'],
  'application/pdf': ['pdf'],
  'application/zip': [
    'zip', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'sketch', 'fig',
  ],
  'application/gzip': ['gz', 'tgz'],
  'application/x-tar': ['tar'],
  'application/x-bzip2': ['bz2'],
  'application/x-xz': ['xz'],
  'application/x-7z-compressed': ['7z'],
  'application/vnd.rar': ['rar'],
  'application/x-rar-compressed': ['rar'],
  'application/msword': ['doc'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/rtf': ['rtf'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/x-wav': ['wav'],
  'audio/ogg': ['ogg', 'oga'],
  'audio/flac': ['flac'],
  'audio/x-flac': ['flac'],
  'audio/mp4': ['m4a', 'mp4'],
  'audio/aac': ['aac'],
  'video/mp4': ['mp4', 'm4v', 'mov'],
  'video/quicktime': ['mov', 'mp4'],
  'video/webm': ['webm'],
  'video/x-msvideo': ['avi'],
  'video/x-matroska': ['mkv'],
  'font/ttf': ['ttf'],
  'font/otf': ['otf'],
  'font/woff': ['woff'],
  'font/woff2': ['woff2'],
  'image/vnd.adobe.photoshop': ['psd'],
};

/** MIME types that execute script in whichever origin serves them. */
const ACTIVE_CONTENT_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/x-shockwave-flash',
  'application/xml',
  'text/xml',
]);

export type InspectionOutcome =
  | {
      ok: true;
      /** MIME type to persist and to serve on download. */
      mimeType: string;
      sniffedMime: string | null;
      /** True when active content was downgraded to octet-stream. */
      neutralized: boolean;
      /** True when the declared type contradicts the signature. Logged, not fatal. */
      declaredMismatch: boolean;
    }
  | { ok: false; reason: string };

export interface InspectOptions {
  /** First `DETECTION_BYTES` of the upload (may be shorter for small files). */
  head: Buffer;
  declaredMime: string | undefined;
  filename: string;
  extension: string | null;
}

/**
 * Normalises a declared MIME type: lower-cased, parameters (`; charset=...`)
 * stripped, and anything malformed collapsed to the generic binary type.
 */
export function normalizeMime(declared: string | undefined | null): string {
  if (!declared) return DEFAULT_MIME;
  const value = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(value) ? value : DEFAULT_MIME;
}

function signaturesAgree(sniffed: string, declared: string): boolean {
  return sniffed === declared || (EQUIVALENT_SIGNATURES[sniffed] ?? []).includes(declared);
}

/** `*` in the configured list disables extension filtering entirely. */
function extensionAllowed(extension: string | null): boolean {
  const allowlist = env.ALLOWED_FILE_EXTENSIONS;
  if (allowlist.includes('*')) return true;
  if (extension === null) return false;
  return allowlist.includes(extension);
}

function mimeAllowed(mimeType: string): boolean {
  const allowlist = env.ALLOWED_MIME_TYPES;
  // An empty list means "acceptance is decided by the extension allowlist".
  if (allowlist.length === 0 || allowlist.includes('*')) return true;
  return allowlist.includes(mimeType);
}

/**
 * Validates the head of an upload and decides which MIME type to persist.
 *
 * Returning `ok: false` means the bytes are refused before anything is written,
 * so a rejected file never reaches storage.
 */
export async function inspectUpload(options: InspectOptions): Promise<InspectionOutcome> {
  const { head, filename, extension } = options;
  const declaredMime = normalizeMime(options.declaredMime);

  // ---- 1. Extension: blocklist backstop, then the allowlist ---------------
  if (isBlockedExtension(extension)) {
    return { ok: false, reason: `Files with a .${extension} extension are not allowed.` };
  }
  if (hasBlockedInnerExtension(filename)) {
    return { ok: false, reason: 'Files with a hidden executable extension are not allowed.' };
  }
  if (!extensionAllowed(extension)) {
    return {
      ok: false,
      reason: extension
        ? `The .${extension} file type is not accepted.`
        : 'Files must have a recognised extension.',
    };
  }

  // ---- 2 & 3. Signature ---------------------------------------------------
  const sniffed = head.length > 0 ? await fileTypeFromBuffer(head) : undefined;
  const sniffedMime = sniffed?.mime ?? null;

  // ---- 4. Active content is neutralised, not refused ----------------------
  // Users legitimately want to keep .html and .svg files. Storing them as
  // opaque bytes, combined with the download headers in lib/http.ts, makes a
  // stored XSS payload inert without removing a valid use case.
  if (
    isActiveContentExtension(extension) ||
    (sniffedMime !== null && ACTIVE_CONTENT_MIMES.has(sniffedMime))
  ) {
    return {
      ok: true,
      mimeType: DEFAULT_MIME,
      sniffedMime,
      neutralized: true,
      declaredMismatch: false,
    };
  }

  if (sniffedMime !== null) {
    // The signature must be consistent with the extension the user claimed.
    // A PDF arriving as `photo.png` is refused here rather than silently
    // stored under a type that contradicts its name.
    const permitted = SIGNATURE_EXTENSIONS[sniffedMime];
    if (permitted && extension && !permitted.includes(extension)) {
      return {
        ok: false,
        reason: `The file content does not match its .${extension} extension.`,
      };
    }
    if (!mimeAllowed(sniffedMime)) {
      return { ok: false, reason: `Files of type ${sniffedMime} are not accepted.` };
    }

    return {
      ok: true,
      mimeType: sniffedMime,
      sniffedMime,
      neutralized: false,
      // Not an error — browsers guess badly — but a deliberate spoof looks
      // exactly like this, so it is worth a log line.
      declaredMismatch: declaredMime !== DEFAULT_MIME && !signaturesAgree(sniffedMime, declaredMime),
    };
  }

  // ---- No signature: only trust the claim for formats that genuinely lack one
  const claimIsCredible =
    extension !== null &&
    SIGNATURE_LESS_EXTENSIONS.has(extension) &&
    (declaredMime.startsWith('text/') ||
      declaredMime === 'application/json' ||
      declaredMime === 'application/x-yaml');

  const mimeType = claimIsCredible ? declaredMime : DEFAULT_MIME;
  if (!mimeAllowed(mimeType)) {
    return { ok: false, reason: `Files of type ${mimeType} are not accepted.` };
  }

  return { ok: true, mimeType, sniffedMime, neutralized: false, declaredMismatch: false };
}

/** Exposed so the API can advertise what it accepts (used by the OpenAPI doc and the UI). */
export function acceptedExtensions(): readonly string[] {
  return env.ALLOWED_FILE_EXTENSIONS;
}
