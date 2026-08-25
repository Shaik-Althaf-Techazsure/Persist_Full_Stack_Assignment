import { describe, it, expect } from 'vitest';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  sanitizeFilename,
  isBlockedExtension,
  hasBlockedInnerExtension,
} from '../src/security/filename.js';
import { inspectUpload, normalizeMime, DETECTION_BYTES } from '../src/security/contentType.js';
import { parseRange } from '../src/modules/files/files.controller.js';
import { MeasuredStream, FileTooLargeError, peekHead } from '../src/modules/files/upload.stream.js';
import { buildStorageKey, assertValidStorageKey } from '../src/storage/keys.js';
import { randomBase62, newPublicSlug } from '../src/lib/ids.js';
import { contentDisposition } from '../src/lib/http.js';
import { PNG_1X1, GIF_1X1, PDF_MINIMAL } from './helpers/fixtures.js';

describe('sanitizeFilename', () => {
  it.each([
    ['report.pdf', 'report.pdf', 'pdf'],
    ['../../etc/passwd', 'passwd', null],
    ['..\\..\\boot.ini', 'boot.ini', 'ini'],
    ['/var/log/syslog.txt', 'syslog.txt', 'txt'],
    ['.hidden', 'hidden', null],
    ['...', 'unnamed-file', null],
    ['', 'unnamed-file', null],
    ['trailing.   ', 'trailing', null],
    ['a<b>c:d"e|f?g*.txt', 'a_b_c_d_e_f_g_.txt', 'txt'],
    ['-rf important.txt', 'rf important.txt', 'txt'],
    ['....//....//evil.txt', 'evil.txt', 'txt'],
    ['UPPER.PDF', 'UPPER.PDF', 'pdf'],
  ])('normalises %j', (input, expectedName, expectedExt) => {
    const result = sanitizeFilename(input);
    expect(result.name).toBe(expectedName);
    expect(result.extension).toBe(expectedExt);
  });

  it('never returns a name containing a path separator', () => {
    for (const input of ['a/b/c.txt', 'a\\b\\c.txt', '..//..//x.txt']) {
      const { name } = sanitizeFilename(input);
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
    }
  });

  it('bounds the length while keeping the extension', () => {
    const { name, extension } = sanitizeFilename(`${'x'.repeat(400)}.tar`);
    expect(name.length).toBeLessThanOrEqual(255);
    expect(extension).toBe('tar');
    expect(name.endsWith('.tar')).toBe(true);
  });

  it('strips the NUL used to hide a second extension', () => {
    // `.php%00.jpg` decodes to a NUL byte; removing control characters *before*
    // reading the extension is what makes the real extension visible.
    const hostile = `shell.php${String.fromCharCode(0)}.jpg`;
    const { name, extension } = sanitizeFilename(hostile);
    expect(name).toBe('shell.php.jpg');
    expect(extension).toBe('jpg');
    // The blocked segment is still visible to the inner-extension check.
    expect(hasBlockedInnerExtension(name)).toBe(true);
  });

  it.each([
    ['.bashrc', 'bashrc'],
    ['-flag.txt', 'flag.txt'],
    ['  spaced.txt', 'spaced.txt'],
  ])('removes the leading %j', (input, expected) => {
    expect(sanitizeFilename(input).name).toBe(expected);
  });

  it('collapses sequential periods', () => {
    expect(sanitizeFilename('a...b.txt').name).toBe('a.b.txt');
  });

  it('keeps international characters', () => {
    expect(sanitizeFilename('rapport-été.pdf').name).toBe('rapport-été.pdf');
    expect(sanitizeFilename('報告書.xlsx').name).toBe('報告書.xlsx');
  });

  it('replaces shell and SQL metacharacters rather than dropping them', () => {
    // Replaced, not deleted, so two distinct names cannot collapse into one.
    const { name } = sanitizeFilename("o'brien; DROP TABLE files.txt");
    expect(name).not.toContain("'");
    expect(name).not.toContain(';');
    expect(name).toContain('_');
  });

  it('ignores an implausible extension', () => {
    // Not an extension: too long to be one, so it is treated as part of the name.
    expect(sanitizeFilename('archive.averylongextension').extension).toBeNull();
  });
});

describe('extension classification', () => {
  it.each(['php', 'exe', 'sh', 'jsp', 'bat', 'jar', 'htaccess', 'phtml', 'ps1'])(
    'always blocks .%s',
    (ext) => {
      expect(isBlockedExtension(ext)).toBe(true);
    },
  );

  it.each(['pdf', 'png', 'txt', 'zip', 'mp4', 'docx'])('does not block .%s', (ext) => {
    expect(isBlockedExtension(ext)).toBe(false);
  });

  it('detects a blocked extension hidden in the middle', () => {
    expect(hasBlockedInnerExtension('invoice.php.pdf')).toBe(true);
    expect(hasBlockedInnerExtension('archive.tar.gz')).toBe(false);
    expect(hasBlockedInnerExtension('report.final.v2.pdf')).toBe(false);
  });
});

describe('normalizeMime', () => {
  it.each([
    ['text/plain; charset=utf-8', 'text/plain'],
    ['IMAGE/PNG', 'image/png'],
    ['', 'application/octet-stream'],
    [undefined, 'application/octet-stream'],
    ['not a mime type', 'application/octet-stream'],
    ['../../etc/passwd', 'application/octet-stream'],
  ])('normalises %j to %s', (input, expected) => {
    expect(normalizeMime(input)).toBe(expected);
  });
});

describe('inspectUpload', () => {
  it('rejects an extension outside the allowlist', async () => {
    // OWASP's primary control: accept only business-critical extensions.
    // `.xyz` is not executable, but it is not on the list either.
    const result = await inspectUpload({
      head: Buffer.from('anything'),
      declaredMime: 'application/octet-stream',
      filename: 'thing.xyz',
      extension: 'xyz',
    });
    expect(result).toMatchObject({ ok: false });
  });

  it('rejects a file with no extension at all', async () => {
    const result = await inspectUpload({
      head: Buffer.from('anything'),
      declaredMime: 'application/octet-stream',
      filename: 'noextension',
      extension: null,
    });
    expect(result).toMatchObject({ ok: false });
  });

  it('refuses content that contradicts an allowlisted extension', async () => {
    // A PDF renamed `photo.png`: both extensions are allowed, but the bytes
    // and the name disagree, which is the classic disguise.
    const result = await inspectUpload({
      head: PDF_MINIMAL,
      declaredMime: 'image/png',
      filename: 'photo.png',
      extension: 'png',
    });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(/does not match/i);
  });

  it('rejects an executable extension', async () => {
    const result = await inspectUpload({
      head: Buffer.from('anything'),
      declaredMime: 'application/pdf',
      filename: 'x.php',
      extension: 'php',
    });
    expect(result.ok).toBe(false);
  });

  it('prefers the signature over the declared type', async () => {
    // Name and bytes agree (.png / PNG); only the client's claim is wrong, and
    // the signature is what gets persisted.
    const result = await inspectUpload({
      head: PNG_1X1,
      declaredMime: 'application/pdf',
      filename: 'image.png',
      extension: 'png',
    });
    expect(result).toMatchObject({ ok: true, mimeType: 'image/png' });
  });

  it('flags a declared type that contradicts the signature', async () => {
    const result = await inspectUpload({
      head: PNG_1X1,
      declaredMime: 'text/plain',
      filename: 'image.png',
      extension: 'png',
    });
    expect(result).toMatchObject({ ok: true, mimeType: 'image/png', declaredMismatch: true });
  });

  it('does not flag a container format that legitimately backs several types', async () => {
    // A .docx is a ZIP; the sniffed and declared types differ without anything
    // suspicious going on, so this must not be reported as a mismatch.
    const zipHeader = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.alloc(60),
    ]);
    const result = await inspectUpload({
      head: zipHeader,
      declaredMime:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: 'contract.docx',
      extension: 'docx',
    });
    expect(result).toMatchObject({ ok: true, declaredMismatch: false });
  });

  it('rejects HTML outright, because it is not on the default allowlist', async () => {
    const result = await inspectUpload({
      head: Buffer.from('<html><script>alert(1)</script></html>'),
      declaredMime: 'text/html',
      filename: 'page.html',
      extension: 'html',
    });
    expect(result).toMatchObject({ ok: false });
  });

  it('neutralises active content that an operator has allowlisted', async () => {
    // `.xml` is on the default list because it is a legitimate data format,
    // but XML can carry script when a browser renders it. The second layer
    // stores it as opaque bytes rather than refusing a valid use case.
    const result = await inspectUpload({
      head: Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
      declaredMime: 'application/xml',
      filename: 'data.xml',
      extension: 'xml',
    });
    expect(result).toMatchObject({
      ok: true,
      mimeType: 'application/octet-stream',
      neutralized: true,
    });
  });

  it('accepts an empty head without throwing', async () => {
    const result = await inspectUpload({
      head: Buffer.alloc(0),
      declaredMime: 'text/plain',
      filename: 'empty.txt',
      extension: 'txt',
    });
    expect(result).toMatchObject({ ok: true, mimeType: 'text/plain' });
  });

  it('refuses to trust a text claim for an unrecognised binary extension', async () => {
    const result = await inspectUpload({
      head: Buffer.from([0x00, 0x01, 0x02, 0x03]),
      declaredMime: 'image/png',
      filename: 'archive.zip',
      extension: 'zip',
    });
    // `.zip` is allowlisted but is not a signature-less format, so an
    // unverifiable claim is discarded in favour of opaque bytes.
    expect(result).toMatchObject({ ok: true, mimeType: 'application/octet-stream' });
  });
});

describe('parseRange', () => {
  const SIZE = 1000;

  it.each([
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=100-', { start: 100, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=0-99999', { start: 0, end: 999 }], // clamped to the object size
    ['bytes=999-999', { start: 999, end: 999 }],
  ])('parses %s', (header, expected) => {
    expect(parseRange(header, SIZE)).toEqual(expected);
  });

  it('returns null when no range is requested', () => {
    expect(parseRange(undefined, SIZE)).toBeNull();
  });

  it('ignores a multi-range request so the full body is served', () => {
    expect(parseRange('bytes=0-49,100-149', SIZE)).toBeNull();
    expect(parseRange('items=0-10', SIZE)).toBeNull();
  });

  it.each(['bytes=1000-', 'bytes=500-499', 'bytes=-', 'bytes=-0'])(
    'reports %s as unsatisfiable',
    (header) => {
      expect(parseRange(header, SIZE)).toBe('invalid');
    },
  );
});

describe('MeasuredStream', () => {
  it('counts bytes and hashes the content', async () => {
    const payload = Buffer.from('the quick brown fox');
    const measured = new MeasuredStream(1024);
    const chunks: Buffer[] = [];

    await pipeline(Readable.from([payload]), measured, async function* (source) {
      for await (const chunk of source) chunks.push(chunk as Buffer);
    });

    expect(measured.byteLength).toBe(payload.length);
    expect(measured.digest()).toBe(createHash('sha256').update(payload).digest('hex'));
    expect(Buffer.concat(chunks).toString()).toBe(payload.toString());
  });

  it('fails as soon as the limit is exceeded', async () => {
    const measured = new MeasuredStream(10);
    const source = Readable.from([Buffer.alloc(6), Buffer.alloc(6)]);

    await expect(
      pipeline(source, measured, async function* (s) {
        for await (const _ of s) {
          /* drain */
        }
      }),
    ).rejects.toBeInstanceOf(FileTooLargeError);
  });

  it('treats the limit as inclusive', async () => {
    const measured = new MeasuredStream(10);
    await pipeline(Readable.from([Buffer.alloc(10)]), measured, async function* (s) {
      for await (const _ of s) {
        /* drain */
      }
    });
    expect(measured.byteLength).toBe(10);
  });
});

describe('peekHead', () => {
  it('replays a stream shorter than the peek window', async () => {
    const { head, stream } = await peekHead(Readable.from([GIF_1X1]), DETECTION_BYTES);
    expect(head.length).toBe(GIF_1X1.length);

    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    // Every byte must survive inspection: nothing consumed, nothing duplicated.
    expect(Buffer.compare(Buffer.concat(chunks), GIF_1X1)).toBe(0);
  });

  it('replays a stream longer than the peek window', async () => {
    const payload = Buffer.concat([PDF_MINIMAL, Buffer.alloc(50_000, 7)]);
    const { head, stream } = await peekHead(Readable.from([payload]), 16);

    expect(head.length).toBe(16);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.compare(Buffer.concat(chunks), payload)).toBe(0);
  });

  it('handles an empty stream', async () => {
    const { head, stream } = await peekHead(Readable.from([]), DETECTION_BYTES);
    expect(head.length).toBe(0);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).length).toBe(0);
  });

  it('rejects when the source fails during inspection', async () => {
    const source = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    await expect(peekHead(source, DETECTION_BYTES)).rejects.toThrow('connection reset');
  });

  it('propagates a source failure that happens after inspection', async () => {
    // Enough bytes to satisfy the peek, then a failure mid-transfer. The error
    // must reach the replayed stream, otherwise the storage write would hang
    // waiting on a source that will never produce another byte.
    let pushed = false;
    const source = new Readable({
      read() {
        if (!pushed) {
          pushed = true;
          this.push(Buffer.alloc(64));
          return;
        }
        this.destroy(new Error('disk on fire'));
      },
    });

    const { head, stream } = await peekHead(source, 32);
    expect(head.length).toBe(32);

    await expect(
      (async () => {
        for await (const _ of stream) {
          /* drain */
        }
      })(),
    ).rejects.toThrow('disk on fire');
  });
});

describe('storage keys', () => {
  it('generates a key that contains no user input', () => {
    const key = buildStorageKey('7f6b1a3c-1111-4222-8333-444455556666');
    expect(key).toMatch(/^u[0-9a-f-]{36}\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/);
    expect(() => assertValidStorageKey(key)).not.toThrow();
  });

  it('produces a distinct key for every call', () => {
    const owner = '7f6b1a3c-1111-4222-8333-444455556666';
    const keys = new Set(Array.from({ length: 50 }, () => buildStorageKey(owner)));
    expect(keys.size).toBe(50);
  });

  it.each([
    '../../../etc/passwd',
    'u123/../../etc/passwd',
    'plain-key',
    '',
    '/absolute/path',
  ])('refuses the malformed key %j', (key) => {
    expect(() => assertValidStorageKey(key)).toThrow();
  });
});

describe('random identifiers', () => {
  it('produces slugs of the documented length and alphabet', () => {
    for (let i = 0; i < 100; i += 1) {
      expect(newPublicSlug()).toMatch(/^[A-Za-z0-9]{22}$/);
    }
  });

  it('produces no duplicates across many draws', () => {
    const slugs = new Set(Array.from({ length: 5000 }, () => newPublicSlug()));
    expect(slugs.size).toBe(5000);
  });

  it('distributes characters without modulo bias', () => {
    // Rejection sampling should keep every bucket close to uniform. With 62k
    // characters the expected count per symbol is 1000; a biased `% 62` would
    // push the first four symbols roughly 25% high.
    const counts = new Map<string, number>();
    const sample = randomBase62(62_000);
    for (const char of sample) counts.set(char, (counts.get(char) ?? 0) + 1);

    expect(counts.size).toBe(62);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(800);
      expect(count).toBeLessThan(1200);
    }
  });
});

describe('contentDisposition', () => {
  it('always marks the response as an attachment', () => {
    expect(contentDisposition('report.pdf')).toContain('attachment;');
  });

  it('provides an ASCII fallback and a UTF-8 parameter', () => {
    const value = contentDisposition('rapport-été.txt');
    expect(value).toContain('filename="rapport-_t_.txt"');
    expect(value).toContain(`filename*=UTF-8''${encodeURIComponent('rapport-été.txt')}`);
  });

  it('escapes quotes and backslashes in the fallback', () => {
    const value = contentDisposition('we"ird\\name.txt');
    // The quoted-string must not be terminated early by the filename itself.
    const fallback = /filename="([^"]*)"/.exec(value)?.[1] ?? '';
    expect(fallback).not.toContain('"');
    expect(fallback).not.toContain('\\');
  });

  it('strips control characters that could split the header', () => {
    const value = contentDisposition(`a${String.fromCharCode(13)}${String.fromCharCode(10)}b.txt`);
    expect(value).not.toContain(String.fromCharCode(13));
    expect(value).not.toContain(String.fromCharCode(10));
  });
});
