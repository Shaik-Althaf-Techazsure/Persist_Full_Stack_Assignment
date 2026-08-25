import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { getApp, resetDatabase, createUser, closeResources, type TestUser } from './helpers/app.js';
import { PDF_MINIMAL, PNG_1X1, PLAIN_TEXT } from './helpers/fixtures.js';

/**
 * HTTP semantics from the REST API design guidance: correct status codes,
 * `Location` on creation, conditional requests for caching and optimistic
 * concurrency, content negotiation, pagination, projections, and hypermedia.
 */

function upload(user: TestUser, buffer: Buffer, filename: string) {
  return user.agent.post('/api/v1/files').attach('file', buffer, filename);
}

async function createFile(user: TestUser, name = 'report.pdf') {
  const response = await upload(user, PDF_MINIMAL, name).expect(201);
  return response.body.data as { id: string; updatedAt: string };
}

describe('HTTP semantics', () => {
  beforeEach(resetDatabase);
  afterAll(closeResources);

  describe('Resource creation', () => {
    it('returns 201 with a Location header naming the new resource', async () => {
      const user = await createUser();
      const response = await upload(user, PDF_MINIMAL, 'report.pdf').expect(201);

      expect(response.headers.location).toBe(`/api/v1/files/${response.body.data.id}`);
      // A client can follow Location straight to the resource.
      await user.agent.get(response.headers.location as string).expect(200);
    });

    it('returns a strong ETag on the created resource', async () => {
      const user = await createUser();
      const response = await upload(user, PDF_MINIMAL, 'report.pdf').expect(201);
      // Strong, because If-Match requires the strong comparison function and a
      // weak validator could never satisfy a conditional write.
      expect(response.headers.etag).toBeTruthy();
      expect(response.headers.etag).not.toMatch(/^W\//);
    });
  });

  describe('Conditional GET (caching)', () => {
    it('returns 304 when the client already has the current metadata', async () => {
      const user = await createUser();
      const file = await createFile(user);

      const first = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
      const etag = first.headers.etag as string;
      expect(etag).toBeTruthy();

      const second = await user.agent
        .get(`/api/v1/files/${file.id}`)
        .set('If-None-Match', etag)
        .expect(304);

      expect(second.body).toEqual({});
    });

    it('returns 200 again once the resource changes', async () => {
      const user = await createUser();
      const file = await createFile(user);

      const first = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
      const etag = first.headers.etag as string;

      await user.agent.patch(`/api/v1/files/${file.id}`).send({ name: 'renamed.pdf' }).expect(200);

      await user.agent.get(`/api/v1/files/${file.id}`).set('If-None-Match', etag).expect(200);
    });

    it('skips re-sending the body when a download is unchanged', async () => {
      const user = await createUser();
      const created = await upload(user, PNG_1X1, 'image.png').expect(201);

      const first = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);
      const etag = first.headers.etag as string;
      // The content hash is itself the validator.
      expect(etag).toMatch(/^"[0-9a-f]{64}"$/);

      await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .set('If-None-Match', etag)
        .expect(304);
    });

    it('still serves a range request even when If-None-Match matches', async () => {
      // A resumed download presents the validator to prove it is resuming the
      // same object; answering 304 there would break resumption entirely.
      const user = await createUser();
      const created = await upload(user, PDF_MINIMAL, 'doc.pdf').expect(201);

      const first = await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .expect(200);

      await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .set('If-None-Match', first.headers.etag as string)
        .set('Range', 'bytes=0-9')
        .expect(206);
    });
  });

  describe('Conditional writes (optimistic concurrency)', () => {
    it('applies an update when the validator is current', async () => {
      const user = await createUser();
      const file = await createFile(user);
      const read = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);

      await user.agent
        .patch(`/api/v1/files/${file.id}`)
        .set('If-Match', read.headers.etag as string)
        .send({ name: 'updated.pdf' })
        .expect(200);
    });

    it('rejects an update built on a stale read with 412', async () => {
      const user = await createUser();
      const file = await createFile(user);
      const read = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
      const staleEtag = read.headers.etag as string;

      // Someone else changes the file first.
      await user.agent.patch(`/api/v1/files/${file.id}`).send({ name: 'theirs.pdf' }).expect(200);

      const response = await user.agent
        .patch(`/api/v1/files/${file.id}`)
        .set('If-Match', staleEtag)
        .send({ name: 'mine.pdf' })
        .expect(412);

      expect(response.body.error.code).toBe('PRECONDITION_FAILED');

      // The first writer's change survived; the stale write did not land.
      const final = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
      expect(final.body.data.name).toBe('theirs.pdf');
    });

    it('rejects a stale delete with 412', async () => {
      const user = await createUser();
      const file = await createFile(user);
      const read = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
      const staleEtag = read.headers.etag as string;

      await user.agent.patch(`/api/v1/files/${file.id}`).send({ name: 'changed.pdf' }).expect(200);

      await user.agent
        .delete(`/api/v1/files/${file.id}`)
        .set('If-Match', staleEtag)
        .expect(412);

      // Still there.
      await user.agent.get(`/api/v1/files/${file.id}`).expect(200);
    });

    it('treats a missing If-Match as last-write-wins', async () => {
      const user = await createUser();
      const file = await createFile(user);
      await user.agent.patch(`/api/v1/files/${file.id}`).send({ name: 'a.pdf' }).expect(200);
      await user.agent.patch(`/api/v1/files/${file.id}`).send({ name: 'b.pdf' }).expect(200);
    });
  });

  describe('Content negotiation', () => {
    it('returns 406 when the client cannot accept JSON', async () => {
      const user = await createUser();
      const response = await user.agent
        .get('/api/v1/auth/me')
        .set('Accept', 'application/xml')
        .expect(406);
      expect(response.body.error.code).toBe('NOT_ACCEPTABLE');
    });

    it('accepts a wildcard Accept header', async () => {
      const user = await createUser();
      await user.agent.get('/api/v1/auth/me').set('Accept', '*/*').expect(200);
    });

    it('ignores q-values when matching', async () => {
      const user = await createUser();
      await user.agent
        .get('/api/v1/auth/me')
        .set('Accept', 'application/json;q=0.9, text/plain;q=0.1')
        .expect(200);
    });

    it('returns 415 for a body in an unsupported media type', async () => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/login')
        .set('Content-Type', 'text/plain')
        .send('email=a@b.com')
        .expect(415);
      expect(response.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    });

    it('does not apply JSON negotiation to downloads', async () => {
      // A browser navigating to a download sends a narrow Accept header that
      // never mentions JSON; refusing it would break every download.
      const user = await createUser();
      const created = await upload(user, PNG_1X1, 'image.png').expect(201);
      await user.agent
        .get(`/api/v1/files/${created.body.data.id}/download`)
        .set('Accept', 'image/avif,image/webp,*/*;q=0.8')
        .expect(200);
    });
  });

  describe('Pagination', () => {
    async function seed(user: TestUser, count: number) {
      for (let i = 0; i < count; i += 1) {
        await upload(user, PLAIN_TEXT, `file-${String(i).padStart(2, '0')}.txt`).expect(201);
      }
    }

    it('supports offset-based pagination', async () => {
      const user = await createUser();
      await seed(user, 5);

      const response = await user.agent
        .get('/api/v1/files?offset=2&limit=2&sort=name&order=asc')
        .expect(200);

      expect(response.body.data).toHaveLength(2);
      expect(response.body.data.map((f: { name: string }) => f.name)).toEqual([
        'file-02.txt',
        'file-03.txt',
      ]);
      expect(response.body.pagination).toMatchObject({ offset: 2, limit: 2, total: 5, hasMore: true });
    });

    it('keeps page-based pagination working alongside offset', async () => {
      const user = await createUser();
      await seed(user, 5);

      const byPage = await user.agent.get('/api/v1/files?page=2&limit=2&sort=name&order=asc');
      const byOffset = await user.agent.get('/api/v1/files?offset=2&limit=2&sort=name&order=asc');

      expect(byPage.body.data).toEqual(byOffset.body.data);
    });

    it('reports hasMore false on the last page', async () => {
      const user = await createUser();
      await seed(user, 3);
      const response = await user.agent.get('/api/v1/files?offset=2&limit=2').expect(200);
      expect(response.body.pagination.hasMore).toBe(false);
    });

    it('provides next and prev links only where they exist', async () => {
      const user = await createUser();
      await seed(user, 5);

      const first = await user.agent.get('/api/v1/files?limit=2').expect(200);
      expect(first.body.links.next).toBeDefined();
      expect(first.body.links.prev).toBeUndefined();

      const middle = await user.agent.get('/api/v1/files?offset=2&limit=2').expect(200);
      expect(middle.body.links.next).toBeDefined();
      expect(middle.body.links.prev).toBeDefined();

      const last = await user.agent.get('/api/v1/files?offset=4&limit=2').expect(200);
      expect(last.body.links.next).toBeUndefined();
      expect(last.body.links.prev).toBeDefined();
    });

    it('follows its own next link correctly', async () => {
      const user = await createUser();
      await seed(user, 4);

      const first = await user.agent.get('/api/v1/files?limit=2&sort=name&order=asc').expect(200);
      const next = await user.agent.get(first.body.links.next.href).expect(200);

      const firstIds = first.body.data.map((f: { id: string }) => f.id);
      const nextIds = next.body.data.map((f: { id: string }) => f.id);
      // No overlap and no gap between consecutive pages.
      expect(firstIds.filter((id: string) => nextIds.includes(id))).toHaveLength(0);
      expect(nextIds).toHaveLength(2);
    });

    it('caps the page size so a client cannot request the whole table', async () => {
      const user = await createUser();
      await user.agent.get('/api/v1/files?limit=1000').expect(422);
    });

    it('rejects a negative offset', async () => {
      const user = await createUser();
      await user.agent.get('/api/v1/files?offset=-1').expect(422);
    });
  });

  describe('Field projection', () => {
    it('returns only the requested fields', async () => {
      const user = await createUser();
      await createFile(user);

      const response = await user.agent.get('/api/v1/files?fields=id,name').expect(200);

      expect(Object.keys(response.body.data[0]).sort()).toEqual(['id', 'name']);
    });

    it('rejects a field that is not projectable', async () => {
      // The allowlist is what stops `?fields=storageKey` from becoming a
      // disclosure bug.
      const user = await createUser();
      await user.agent.get('/api/v1/files?fields=storageKey').expect(422);
      await user.agent.get('/api/v1/files?fields=ownerId').expect(422);
      await user.agent.get('/api/v1/files?fields=id,passwordHash').expect(422);
    });

    it('returns the full representation when no projection is requested', async () => {
      const user = await createUser();
      await createFile(user);
      const response = await user.agent.get('/api/v1/files').expect(200);
      expect(Object.keys(response.body.data[0])).toContain('checksumSha256');
    });
  });

  describe('Hypermedia controls', () => {
    it('describes the available operations on a private file', async () => {
      const user = await createUser();
      const file = await createFile(user);
      const response = await user.agent.get(`/api/v1/files/${file.id}`).expect(200);

      const links = response.body.data.links;
      expect(links.self).toEqual({ href: `/api/v1/files/${file.id}`, method: 'GET' });
      expect(links.download.method).toBe('GET');
      expect(links.update.method).toBe('PATCH');
      expect(links.delete.method).toBe('DELETE');
      // A private file has nothing to share yet.
      expect(links.share).toBeUndefined();
      expect(links['rotate-share']).toBeUndefined();
    });

    it('offers share controls once the file is public', async () => {
      const user = await createUser();
      const file = await createFile(user);
      const shared = await user.agent
        .patch(`/api/v1/files/${file.id}`)
        .send({ visibility: 'public' })
        .expect(200);

      // The link set changes with the resource state — hypertext as the engine
      // of application state.
      expect(shared.body.data.links.share.method).toBe('GET');
      expect(shared.body.data.links['rotate-share'].method).toBe('POST');
    });
  });

  describe('Capability discovery', () => {
    it('publishes the upload constraints', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1/uploads/constraints').expect(200);

      expect(response.body.data.maxFileSizeBytes).toBeGreaterThan(0);
      expect(response.body.data.allowedExtensions).toContain('pdf');
      expect(response.body.data.multipartFieldName).toBe('file');
    });

    it('publishes an OpenAPI document describing every route', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1/openapi.json').expect(200);
      expect(response.body.openapi).toMatch(/^3\./);
      expect(Object.keys(response.body.paths).length).toBeGreaterThan(10);
    });
  });

  describe('Distributed tracing', () => {
    it('echoes a W3C traceparent so a request can be followed across services', async () => {
      const app = await getApp();
      const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
      const response = await request(app)
        .get('/api/v1')
        .set('traceparent', traceparent)
        .expect(200);

      expect(response.headers.traceparent).toBe(traceparent);
    });

    it('ignores a malformed traceparent', async () => {
      const app = await getApp();
      const response = await request(app)
        .get('/api/v1')
        .set('traceparent', 'not-a-valid-traceparent')
        .expect(200);
      expect(response.headers.traceparent).toBeUndefined();
    });
  });
});
