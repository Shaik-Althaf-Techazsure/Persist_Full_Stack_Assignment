import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { getApp, resetDatabase, createUser, closeResources, type TestUser } from './helpers/app.js';
import { PNG_1X1, PDF_MINIMAL, PLAIN_TEXT, binaryOfSize } from './helpers/fixtures.js';

/** Matches MAX_FILE_SIZE_BYTES in tests/setup.ts. */
const MAX_FILE_SIZE = 2 * 1024 * 1024;

/** Uploads a buffer as multipart/form-data and returns the response. */
function upload(user: TestUser, buffer: Buffer, filename: string, visibility?: 'private' | 'public') {
  const req = user.agent.post('/api/v1/files');
  if (visibility) req.field('visibility', visibility);
  return req.attach('file', buffer, filename);
}

describe('Files', () => {
  beforeEach(resetDatabase);
  afterAll(closeResources);

  describe('Upload', () => {
    it('stores a file and returns its metadata', async () => {
      const user = await createUser();
      const response = await upload(user, PNG_1X1, 'avatar.png').expect(201);

      expect(response.body.data).toMatchObject({
        name: 'avatar.png',
        extension: 'png',
        mimeType: 'image/png',
        sizeBytes: PNG_1X1.length,
        visibility: 'private',
        downloadCount: 0,
        shareUrl: null,
      });
      expect(response.body.data.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('records a checksum matching the uploaded bytes', async () => {
      const user = await createUser();
      const payload = binaryOfSize(64 * 1024);
      const response = await upload(user, payload, 'data.zip').expect(201);

      expect(response.body.data.checksumSha256).toBe(
        createHash('sha256').update(payload).digest('hex'),
      );
    });

    it('never exposes the internal storage key', async () => {
      const user = await createUser();
      const response = await upload(user, PLAIN_TEXT, 'notes.txt').expect(201);
      const body = JSON.stringify(response.body);
      expect(body).not.toContain('storageKey');
      expect(body).not.toContain('ownerId');
    });

    it('can be created public in a single request', async () => {
      const user = await createUser();
      const response = await upload(user, PDF_MINIMAL, 'report.pdf', 'public').expect(201);
      expect(response.body.data.visibility).toBe('public');
      expect(response.body.data.shareUrl).toMatch(/\/s\/[A-Za-z0-9]{22}$/);
    });

    it('rejects an anonymous upload', async () => {
      const app = await getApp();
      await request(app).post('/api/v1/files').attach('file', PNG_1X1, 'a.png').expect(401);
    });

    it('rejects an empty file', async () => {
      const user = await createUser();
      const response = await upload(user, Buffer.alloc(0), 'empty.txt').expect(400);
      expect(response.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects a request with no file part', async () => {
      const user = await createUser();
      const response = await user.agent.post('/api/v1/files').field('visibility', 'private').expect(400);
      expect(response.body.error.code).toBe('BAD_REQUEST');
    });

    it('rejects a non-multipart body', async () => {
      const user = await createUser();
      const response = await user.agent
        .post('/api/v1/files')
        .send({ file: 'not-multipart' })
        .expect(415);
      expect(response.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    });

    it('rejects a file above the size limit', async () => {
      const user = await createUser();
      // The suite configures MAX_FILE_SIZE_BYTES to 2 MiB.
      const response = await upload(user, binaryOfSize(3 * 1024 * 1024), 'big.zip').expect(413);
      expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('treats the size limit as inclusive', async () => {
      // A file of exactly the advertised maximum must be accepted; one byte
      // more must not. Busboy's own fileSize limit is exclusive, so this pins
      // down the boundary the API actually promises.
      const user = await createUser();
      const atLimit = await upload(user, binaryOfSize(MAX_FILE_SIZE), 'exact.zip');
      expect(atLimit.status).toBe(201);

      const overLimit = await upload(user, binaryOfSize(MAX_FILE_SIZE + 1), 'over.zip');
      expect(overLimit.status).toBe(413);
    });

    it('leaves no orphaned object behind when an upload is rejected', async () => {
      const user = await createUser();
      await upload(user, binaryOfSize(3 * 1024 * 1024), 'big.zip').expect(413);

      const list = await user.agent.get('/api/v1/files').expect(200);
      expect(list.body.data).toHaveLength(0);

      const me = await user.agent.get('/api/v1/auth/me').expect(200);
      expect(me.body.data.storage.usedBytes).toBe(0);
    });
  });

  describe('Quota', () => {
    it('refuses an upload that would exceed the quota', async () => {
      const user = await createUser();
      // Quota is 5 MiB, per-file limit 2 MiB.
      for (let i = 0; i < 2; i += 1) {
        await upload(user, binaryOfSize(2 * 1024 * 1024), `chunk${i}.zip`).expect(201);
      }
      const response = await upload(user, binaryOfSize(2 * 1024 * 1024), 'overflow.zip').expect(413);
      expect(response.body.error.code).toBe('QUOTA_EXCEEDED');
    });

    it('releases quota when a file is deleted', async () => {
      const user = await createUser();
      const created = await upload(user, binaryOfSize(1024 * 1024), 'one.zip').expect(201);

      const before = await user.agent.get('/api/v1/auth/me').expect(200);
      expect(before.body.data.storage.usedBytes).toBe(1024 * 1024);

      await user.agent.delete(`/api/v1/files/${created.body.data.id}`).expect(204);

      const after = await user.agent.get('/api/v1/auth/me').expect(200);
      expect(after.body.data.storage.usedBytes).toBe(0);
    });
  });

  describe('Listing', () => {
    async function seed(user: TestUser) {
      await upload(user, PNG_1X1, 'alpha.png').expect(201);
      await upload(user, PDF_MINIMAL, 'beta.pdf', 'public').expect(201);
      await upload(user, PLAIN_TEXT, 'gamma.txt').expect(201);
    }

    it('returns only the requesting user files', async () => {
      const alice = await createUser();
      const bob = await createUser();
      await seed(alice);
      await upload(bob, PNG_1X1, 'bob-only.png').expect(201);

      const response = await alice.agent.get('/api/v1/files').expect(200);
      expect(response.body.data).toHaveLength(3);
      expect(response.body.data.map((f: { name: string }) => f.name)).not.toContain('bob-only.png');
    });

    it('paginates', async () => {
      const user = await createUser();
      await seed(user);

      const page1 = await user.agent.get('/api/v1/files?limit=2&page=1').expect(200);
      const page2 = await user.agent.get('/api/v1/files?limit=2&page=2').expect(200);

      expect(page1.body.data).toHaveLength(2);
      expect(page2.body.data).toHaveLength(1);
      expect(page1.body.pagination).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });
    });

    it('filters by visibility', async () => {
      const user = await createUser();
      await seed(user);

      const response = await user.agent.get('/api/v1/files?visibility=public').expect(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].name).toBe('beta.pdf');
    });

    it('searches by name, case-insensitively', async () => {
      const user = await createUser();
      await seed(user);

      const response = await user.agent.get('/api/v1/files?search=ALPHA').expect(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].name).toBe('alpha.png');
    });

    it('treats LIKE wildcards in the search term as literal characters', async () => {
      const user = await createUser();
      await seed(user);

      const response = await user.agent.get('/api/v1/files?search=%25').expect(200);
      expect(response.body.data).toHaveLength(0);
    });

    it('sorts by name ascending', async () => {
      const user = await createUser();
      await seed(user);

      const response = await user.agent.get('/api/v1/files?sort=name&order=asc').expect(200);
      expect(response.body.data.map((f: { name: string }) => f.name)).toEqual([
        'alpha.png',
        'beta.pdf',
        'gamma.txt',
      ]);
    });

    it('rejects an out-of-range limit', async () => {
      const user = await createUser();
      await user.agent.get('/api/v1/files?limit=5000').expect(422);
    });
  });

  describe('Authorization', () => {
    let owner: TestUser;
    let intruder: TestUser;
    let fileId: string;

    beforeEach(async () => {
      owner = await createUser();
      intruder = await createUser();
      const created = await upload(owner, PNG_1X1, 'private.png').expect(201);
      fileId = created.body.data.id;
    });

    it('hides another user file behind a 404 rather than a 403', async () => {
      // A 403 would confirm the id exists and allow enumeration.
      await intruder.agent.get(`/api/v1/files/${fileId}`).expect(404);
    });

    it.each([
      ['read', (u: TestUser, id: string) => u.agent.get(`/api/v1/files/${id}`)],
      ['download', (u: TestUser, id: string) => u.agent.get(`/api/v1/files/${id}/download`)],
      ['rename', (u: TestUser, id: string) => u.agent.patch(`/api/v1/files/${id}`).send({ name: 'x' })],
      ['delete', (u: TestUser, id: string) => u.agent.delete(`/api/v1/files/${id}`)],
      ['share', (u: TestUser, id: string) => u.agent.post(`/api/v1/files/${id}/share/rotate`)],
    ])('denies %s to a non-owner', async (_label, action) => {
      await action(intruder, fileId).expect(404);
    });

    it('denies every operation to an anonymous caller', async () => {
      const app = await getApp();
      await request(app).get(`/api/v1/files/${fileId}`).expect(401);
      await request(app).get(`/api/v1/files/${fileId}/download`).expect(401);
      await request(app).delete(`/api/v1/files/${fileId}`).expect(401);
    });

    it('rejects a malformed file id before touching the database', async () => {
      await owner.agent.get('/api/v1/files/not-a-uuid').expect(422);
    });

    it('returns 404 for a well-formed but unknown id', async () => {
      await owner.agent.get('/api/v1/files/00000000-0000-4000-8000-000000000000').expect(404);
    });
  });

  describe('Download', () => {
    it('returns the exact bytes that were uploaded', async () => {
      const user = await createUser();
      const payload = binaryOfSize(200 * 1024);
      const created = await upload(user, payload, 'payload.zip').expect(201);

      const response = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(Buffer.compare(response.body as Buffer, payload)).toBe(0);
    });

    it('forces a download and blocks content sniffing', async () => {
      const user = await createUser();
      const created = await upload(user, PNG_1X1, 'image.png').expect(201);

      const response = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);

      expect(response.headers['content-disposition']).toContain('attachment');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-security-policy']).toContain('sandbox');
    });

    it('supports byte ranges', async () => {
      const user = await createUser();
      const payload = binaryOfSize(10_000);
      const created = await upload(user, payload, 'ranged.zip').expect(201);

      const response = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .set('Range', 'bytes=100-199')
        .expect(206);

      expect(response.headers['content-range']).toBe('bytes 100-199/10000');
      expect(response.headers['content-length']).toBe('100');
    });

    it('rejects an unsatisfiable range', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'small.txt').expect(201);

      const response = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .set('Range', 'bytes=99999-')
        .expect(416);

      expect(response.headers['content-range']).toBe(`bytes */${PLAIN_TEXT.length}`);
    });

    it('increments the download counter', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'counted.txt').expect(201);
      await user.agent.get(`/api/v1/files/${created.body.data.id}/download`).expect(200);

      // The counter is updated out of band; poll briefly rather than sleeping.
      let count = 0;
      for (let attempt = 0; attempt < 20 && count === 0; attempt += 1) {
        const response = await user.agent.get(`/api/v1/files/${created.body.data.id}`).expect(200);
        count = response.body.data.downloadCount;
        if (count === 0) await new Promise((r) => setTimeout(r, 25));
      }
      expect(count).toBe(1);
    });

    it('answers HEAD with metadata and no body', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'head.txt').expect(201);

      const response = await user.agent
        .head(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);

      expect(response.headers['content-length']).toBe(String(PLAIN_TEXT.length));
      expect(response.body).toEqual({});
    });
  });

  describe('Update and delete', () => {
    it('renames a file and sanitises the new name', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'original.txt').expect(201);

      const response = await user.agent
        .patch(`/api/v1/files/${created.body.data.id}`)
        .send({ name: '../../etc/renamed.txt' })
        .expect(200);

      expect(response.body.data.name).toBe('renamed.txt');
    });

    it('rejects an empty update', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'x.txt').expect(201);
      await user.agent.patch(`/api/v1/files/${created.body.data.id}`).send({}).expect(422);
    });

    it('deletes a file and makes it unreachable', async () => {
      const user = await createUser();
      const created = await upload(user, PLAIN_TEXT, 'gone.txt').expect(201);
      const id = created.body.data.id;

      await user.agent.delete(`/api/v1/files/${id}`).expect(204);
      await user.agent.get(`/api/v1/files/${id}`).expect(404);
      await user.agent.get(`/api/v1/files/${id}/download`).expect(404);
      // Deleting twice is a 404, not a 500.
      await user.agent.delete(`/api/v1/files/${id}`).expect(404);
    });
  });
});
