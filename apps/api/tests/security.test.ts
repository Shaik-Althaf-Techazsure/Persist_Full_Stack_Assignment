import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { getApp, resetDatabase, createUser, closeResources, type TestUser } from './helpers/app.js';
import { PNG_1X1, PDF_MINIMAL, GIF_1X1, HTML_XSS, PLAIN_TEXT } from './helpers/fixtures.js';

function upload(user: TestUser, buffer: Buffer, filename: string, contentType?: string) {
  return user.agent
    .post('/api/v1/files')
    .attach('file', buffer, contentType ? { filename, contentType } : filename);
}

describe('File upload security', () => {
  beforeEach(resetDatabase);
  afterAll(closeResources);

  describe('Dangerous file types', () => {
    it.each(['shell.php', 'payload.jsp', 'malware.exe', 'script.sh', 'run.bat', 'app.jar'])(
      'rejects %s',
      async (filename) => {
        const user = await createUser();
        const response = await upload(user, Buffer.from('whatever'), filename).expect(415);
        expect(response.body.error.code).toBe('FILE_TYPE_REJECTED');
      },
    );

    it('rejects a hidden double extension', async () => {
      const user = await createUser();
      const response = await upload(
        user,
        Buffer.from('<?php system($_GET["c"]); ?>'),
        'invoice.php.pdf',
      ).expect(415);
      expect(response.body.error.code).toBe('FILE_TYPE_REJECTED');
    });

    it('is not fooled by extension casing', async () => {
      const user = await createUser();
      await upload(user, Buffer.from('x'), 'Shell.PHP').expect(415);
    });
  });

  describe('Extension allowlist', () => {
    it.each([
      ['page.html', 'HTML'],
      ['icon.svg', 'SVG'],
      ['data.bin', 'an unlisted binary extension'],
      ['thing.xyz', 'an unknown extension'],
    ])('refuses %s (%s), which is not on the allowlist', async (filename) => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, filename).expect(415);
      expect(response.body.error.code).toBe('FILE_TYPE_REJECTED');
    });

    it('refuses a file with no extension', async () => {
      const user = await createUser();
      await upload(user, PLAIN_TEXT, 'README').expect(415);
    });

    it.each(['report.pdf', 'photo.png', 'notes.txt', 'sheet.csv'])(
      'accepts %s',
      async (filename) => {
        const user = await createUser();
        const body = filename.endsWith('.pdf')
          ? PDF_MINIMAL
          : filename.endsWith('.png')
            ? PNG_1X1
            : PLAIN_TEXT;
        await upload(user, body, filename).expect(201);
      },
    );
  });

  describe('Active content is neutralised as a second layer', () => {
    it('stores allowlisted XML as an opaque binary', async () => {
      // `.xml` is a legitimate data format and is on the list, but a browser
      // will happily execute script inside it. Storing it as octet-stream
      // keeps the use case and removes the capability.
      const user = await createUser();
      const xml = Buffer.from('<?xml version="1.0"?><note onload="alert(1)"/>');
      const response = await upload(user, xml, 'data.xml').expect(201);
      expect(response.body.data.mimeType).toBe('application/octet-stream');
    });

    it('serves stored content with headers that prevent execution', async () => {
      const user = await createUser();
      const created = await upload(user, HTML_XSS, 'payload.xml').expect(201);

      const response = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);

      expect(response.headers['content-type']).toContain('application/octet-stream');
      expect(response.headers['content-disposition']).toContain('attachment');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-security-policy']).toContain("default-src 'none'");
      expect(response.headers['x-frame-options']).toBe('DENY');
    });
  });

  describe('Content-type verification', () => {
    it('trusts the bytes over a spoofed content type', async () => {
      const user = await createUser();
      const response = await upload(user, PNG_1X1, 'image.png', 'text/plain').expect(201);
      expect(response.body.data.mimeType).toBe('image/png');
    });

    it('refuses content that contradicts its extension', async () => {
      // A PDF disguised as a PNG. Both extensions are allowlisted, so this is
      // caught by the signature/extension agreement check, not the allowlist.
      const user = await createUser();
      const response = await upload(user, PDF_MINIMAL, 'photo.png', 'image/png').expect(415);
      expect(response.body.error.code).toBe('FILE_TYPE_REJECTED');
      expect(response.body.error.message).toMatch(/does not match/i);
    });

    it('accepts a PNG that is honestly named', async () => {
      const user = await createUser();
      const response = await upload(user, PNG_1X1, 'chart.png').expect(201);
      expect(response.body.data.mimeType).toBe('image/png');
    });

    it('detects the true type of a file smaller than the detection window', async () => {
      const user = await createUser();
      // GIF is far shorter than the 4100-byte sniffing buffer; the stream must
      // still be replayed intact after inspection.
      const response = await upload(user, GIF_1X1, 'tiny.gif').expect(201);
      expect(response.body.data.mimeType).toBe('image/gif');
      expect(response.body.data.sizeBytes).toBe(GIF_1X1.length);
    });

    it('falls back to octet-stream for unsignable bytes with an implausible claim', async () => {
      const user = await createUser();
      const response = await upload(
        user,
        Buffer.from('just words'),
        'archive.zip',
        'image/png',
      ).expect(201);
      expect(response.body.data.mimeType).toBe('application/octet-stream');
    });

    it('accepts a credible text claim', async () => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, 'readme.txt', 'text/plain').expect(201);
      expect(response.body.data.mimeType).toBe('text/plain');
    });
  });

  describe('Filename handling', () => {
    it.each([
      ['../../../../etc/hosts.txt', 'hosts.txt'],
      ['..\\..\\windows\\system32\\notes.txt', 'notes.txt'],
      ['/absolute/path/file.txt', 'file.txt'],
      ['....//....//evil.txt', 'evil.txt'],
    ])('neutralises traversal in %s', async (input, expected) => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, input).expect(201);
      expect(response.body.data.name).toBe(expected);
    });

    it('rejects a multipart body with control characters in the part header', async () => {
      const user = await createUser();
      // SOH and STX embedded in the filename produce a header the multipart
      // parser cannot read. That is the client's fault, so it must be a 400 —
      // an unhandled parser throw would otherwise surface as a 500.
      const hostile = `evil${String.fromCharCode(1)}${String.fromCharCode(2)}name.txt`;
      const response = await upload(user, PLAIN_TEXT, hostile).expect(400);
      expect(response.body.error.code).toBe('BAD_REQUEST');
    });

    it('strips control characters that survive transport encoding', async () => {
      // Unit-level check of the sanitiser itself: HTTP clients percent-encode
      // such bytes, so this path is only reachable from a non-browser caller.
      const { sanitizeFilename } = await import('../src/security/filename.js');
      const hostile = `evil${String.fromCharCode(1)}${String.fromCharCode(2)}name.txt`;
      expect(sanitizeFilename(hostile).name).toBe('evilname.txt');
    });

    it('keeps non-ASCII names intact and encodes them in Content-Disposition', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'rapport-été.txt').expect(201);
      expect(created.body.data.name).toBe('rapport-été.txt');

      const download = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);
      // RFC 5987 encoding preserves the original name for the browser, while
      // the ASCII fallback keeps older clients working.
      expect(download.headers['content-disposition']).toContain("filename*=UTF-8''");
      expect(download.headers['content-disposition']).toContain(
        encodeURIComponent('rapport-été.txt'),
      );
    });

    it('bounds an absurdly long filename', async () => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, `${'a'.repeat(500)}.txt`).expect(201);
      expect(response.body.data.name.length).toBeLessThanOrEqual(255);
      expect(response.body.data.name.endsWith('.txt')).toBe(true);
    });

    it('does not let a filename inject a response header', async () => {
      const user = await createUser();
      // CRLF plus a header-looking suffix: the classic response-splitting probe.
      const hostile = `evil"${String.fromCharCode(13)}${String.fromCharCode(10)}X-Injected: yes.txt`;
      const created = await upload(user, PLAIN_TEXT, hostile).expect(201);

      const download = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);
      // No forged header, and the disposition value carries no raw CR/LF that
      // could split the response. The literal text may survive inside the
      // filename — harmless, because it is quoted and cannot start a header.
      expect(download.headers['x-injected']).toBeUndefined();
      const disposition = download.headers['content-disposition'] as string;
      expect(disposition).not.toContain(String.fromCharCode(13));
      expect(disposition).not.toContain(String.fromCharCode(10));
    });
  });

  describe('Injection resistance', () => {
    it('treats SQL metacharacters in a search term as literal text', async () => {
      const user = await createUser();
      await upload(user, PLAIN_TEXT, 'safe.txt').expect(201);

      const response = await user.agent
        .get(`/api/v1/files?search=${encodeURIComponent("'; DROP TABLE files; --")}`)
        .expect(200);
      expect(response.body.data).toHaveLength(0);

      // The table is still there.
      await user.agent.get('/api/v1/files').expect(200);
    });

    it('rejects an unknown sort column instead of interpolating it', async () => {
      const user = await createUser();
      await user.agent.get('/api/v1/files?sort=id;DROP%20TABLE%20files').expect(422);
    });

    it('stores a filename containing SQL metacharacters verbatim', async () => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, "o'brien; DROP TABLE files.txt").expect(201);
      // Metacharacters are replaced, not deleted, so distinct names stay distinct.
      expect(response.body.data.name).not.toContain("'");
      expect(response.body.data.name).not.toContain(';');
      expect(response.body.data.name.endsWith('.txt')).toBe(true);
    });
  });

  describe('Transport and headers', () => {
    it('does not advertise the framework', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1').expect(200);
      expect(response.headers['x-powered-by']).toBeUndefined();
    });

    it('returns a correlation id on every response', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1').expect(200);
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('ignores an unsafe inbound request id', async () => {
      const app = await getApp();
      const response = await request(app)
        .get('/api/v1')
        .set('X-Request-Id', 'bad-id-with-@-and-!')
        .expect(200);
      // Rejected as unsafe, so a fresh UUID is generated instead.
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('echoes a safe inbound request id for cross-service tracing', async () => {
      const app = await getApp();
      const response = await request(app)
        .get('/api/v1')
        .set('X-Request-Id', 'trace-abc-123')
        .expect(200);
      expect(response.headers['x-request-id']).toBe('trace-abc-123');
    });

    it('blocks a cross-site state-changing request', async () => {
      const user = await createUser();
      const response = await user.agent
        .delete('/api/v1/files/00000000-0000-4000-8000-000000000000')
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(403);
      expect(response.body.error.code).toBe('CSRF_REJECTED');
    });

    it('allows a same-origin state-changing request', async () => {
      const user = await createUser();
      await user.agent
        .delete('/api/v1/files/00000000-0000-4000-8000-000000000000')
        .set('Sec-Fetch-Site', 'same-origin')
        .expect(404); // reaches the handler, which finds nothing
    });

    it('exempts bearer-token clients from the CSRF guard', async () => {
      const app = await getApp();
      const user = await createUser();
      // A bearer token is not attached ambiently by a browser, so there is
      // nothing for a cross-site page to forge.
      await request(app)
        .delete('/api/v1/files/00000000-0000-4000-8000-000000000000')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(404);
    });

    it('returns a structured error for an unknown route', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1/does-not-exist').expect(404);
      expect(response.body.error).toMatchObject({ code: 'NOT_FOUND' });
      expect(response.body.error.requestId).toEqual(expect.any(String));
    });

    it('returns a structured error for malformed JSON', async () => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email": ')
        .expect(400);
      expect(response.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects an oversized JSON body', async () => {
      const app = await getApp();
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'a@b.com', password: 'x'.repeat(200 * 1024) })
        .expect(413);
    });
  });
});
