import path from 'node:path';

/**
 * Filename handling, following the OWASP File Upload Cheat Sheet.
 *
 * Two independent ideas, worth keeping apart:
 *
 *  1. **The name on disk is never the name the user sent.** Storage keys are
 *     generated UUIDs (see storage/keys.ts), which is what OWASP means by
 *     "generate random filenames using UUID/GUID". Path traversal is therefore
 *     structurally impossible rather than merely filtered.
 *  2. **The uploaded name is still normalised**, because it is displayed in the
 *     UI and echoed in `Content-Disposition`. OWASP's guidance for that case is
 *     a restrictive character set, a length bound, no leading period (hidden
 *     files), no sequential periods (traversal), and no leading hyphen or space
 *     (which shells and many CLI tools read as an option flag).
 */

export const MAX_FILENAME_LENGTH = 255;

/**
 * Extensions refused unconditionally, even if an operator adds them to the
 * allowlist. The allowlist is the primary control; this is the backstop that
 * stops a careless configuration change from enabling remote code execution on
 * a misconfigured web server.
 */
const ALWAYS_BLOCKED_EXTENSIONS = new Set([
  // Server-side execution
  'php', 'php2', 'php3', 'php4', 'php5', 'php6', 'php7', 'phps', 'phtml', 'pht', 'phar',
  'jsp', 'jspx', 'jsw', 'jsv', 'jspf', 'asp', 'aspx', 'asa', 'asax', 'ascx', 'ashx', 'asmx',
  'axd', 'cer', 'cgi', 'pl', 'py', 'pyc', 'rb', 'sh', 'bash', 'zsh', 'ksh', 'csh',
  // Windows and cross-platform executables
  'exe', 'dll', 'com', 'bat', 'cmd', 'msi', 'msp', 'mst', 'scr', 'pif', 'cpl', 'gadget',
  'vb', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ws', 'ps1', 'ps1xml', 'ps2', 'psc1',
  'psm1', 'hta', 'jar', 'app', 'deb', 'rpm', 'apk', 'dmg', 'run', 'so', 'dylib',
  // Server configuration that can change how a directory is served
  'htaccess', 'htpasswd', 'config', 'inc', 'ini',
]);

/** Types that execute script in whichever origin serves them. */
const ACTIVE_CONTENT_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'shtm', 'svg', 'svgz',
  'xml', 'xsl', 'xslt', 'mhtml', 'mht', 'swf',
]);

/** ASCII control characters (C0 range plus DEL), including the NUL in `.php%00.jpg`. */
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/g;

/**
 * OWASP's recommended conservative set — letters, digits, hyphen, space,
 * period — plus underscore and brackets, which "report (final).pdf" style names
 * rely on. Anything else becomes an underscore rather than being dropped, so
 * two distinct names cannot silently collapse into one.
 *
 * The Unicode property escapes keep genuine international filenames intact
 * (`otchyot.pdf`, CJK names, accented Latin) while still excluding the
 * punctuation that shells, SQL, and header parsers treat specially.
 */
const DISALLOWED_CHARACTERS = /[^\p{L}\p{N}\-. _()[\]]/gu;

export interface SanitizedFilename {
  /** Safe, display-ready name. */
  name: string;
  /** Lower-case extension without the dot, or null. */
  extension: string | null;
}

/**
 * Reduces an arbitrary client-supplied name to a safe display name.
 *
 * Order matters: directory components go first, then control characters (so a
 * NUL cannot hide a second extension), then the character allowlist, and only
 * then is the extension read. That ordering is what defeats the `.php%00.jpg`
 * and `evil.php .jpg` families of bypass.
 */
export function sanitizeFilename(input: string): SanitizedFilename {
  // Handle both POSIX and Windows separators regardless of host platform.
  let name = input.split(/[\\/]/).pop() ?? '';

  name = name
    .replace(CONTROL_CHARACTERS, '')
    .normalize('NFC')
    .replace(DISALLOWED_CHARACTERS, '_')
    // Sequential periods are a traversal primitive with no legitimate use.
    .replace(/\.{2,}/g, '.')
    // Leading periods create hidden files; leading hyphens and spaces are read
    // as option flags by many command-line tools.
    .replace(/^[.\-\s]+/, '')
    // Windows silently drops trailing dots and spaces, so two names differing
    // only there would collide.
    .replace(/[.\s]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (name === '') name = 'unnamed-file';

  const parsed = path.posix.parse(name);
  const rawExt = parsed.ext.replace(/^\./, '').toLowerCase();
  const extension = /^[a-z0-9]{1,12}$/.test(rawExt) ? rawExt : null;

  if (name.length > MAX_FILENAME_LENGTH) {
    const suffix = extension ? `.${extension}` : '';
    name = parsed.name.slice(0, MAX_FILENAME_LENGTH - suffix.length).trimEnd() + suffix;
  }

  return { name, extension };
}

export function isBlockedExtension(extension: string | null): boolean {
  return extension !== null && ALWAYS_BLOCKED_EXTENSIONS.has(extension);
}

export function isActiveContentExtension(extension: string | null): boolean {
  return extension !== null && ACTIVE_CONTENT_EXTENSIONS.has(extension);
}

/**
 * Detects a blocked extension anywhere in the name, not just at the end.
 *
 * `invoice.php.pdf` exists specifically to pass a last-extension check and then
 * be re-interpreted by a server configured to execute any path containing
 * `.php`. Checking every dot-separated segment closes that.
 */
export function hasBlockedInnerExtension(name: string): boolean {
  const parts = name.toLowerCase().split('.');
  // Skip the base name and the final (separately validated) extension.
  return parts.slice(1, -1).some((part) => ALWAYS_BLOCKED_EXTENSIONS.has(part));
}
