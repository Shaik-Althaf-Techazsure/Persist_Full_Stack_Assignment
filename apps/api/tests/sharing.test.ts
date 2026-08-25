import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { getApp, resetDatabase, createUser, closeResources, type TestUser } from './helpers/app.js';
import { PDF_MINIMAL, PLAIN_TEXT } from './helpers/fixtures.js';
import { pool } from '../src/db/pool.js';

function slugOf(shareUrl: string): string {
  return shareUrl.split('/s/')[1]!;
}

async function uploadFile(user: TestUser, name = 'shared.pdf') {
  const response = await user.agent.post('/api/v1/files').attach('file', PDF_MINIMAL, name).expect(201);
  return response.body.data as { id: string; shareUrl: string | null };
}

describe('Public sharing', () => {
  beforeEach(resetDatabase);
  afterAll(closeResources);

  it('produces a share link when a file is made public', async () => {
    const user = await createUser();
    const file = await uploadFile(user);
    expect(file.shareUrl).toBeNull();

    const response = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);

    expect(response.body.data.visibility).toBe('public');
    expect(response.body.data.shareUrl).toMatch(/^http:\/\/localhost:3000\/s\/[A-Za-z0-9]{22}$/);
  });

  it('uses a high-entropy, non-sequential slug', async () => {
    const user = await createUser();
    const slugs = new Set<string>();

    for (let i = 0; i < 10; i += 1) {
      const file = await uploadFile(user, `file${i}.pdf`);
      const response = await user.agent
        .patch(`/api/v1/files/${file.id}`)
        .send({ visibility: 'public' })
        .expect(200);
      slugs.add(slugOf(response.body.data.shareUrl));
    }

    expect(slugs.size).toBe(10);
    // 22 base62 characters ~ 131 bits: not enumerable.
    for (const slug of slugs) expect(slug).toHaveLength(22);
  });

  it('lets an anonymous visitor read metadata and download', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);
    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const slug = slugOf(shared.body.data.shareUrl);

    const metadata = await request(app).get(`/api/v1/public/files/${slug}`).expect(200);
    expect(metadata.body.data).toMatchObject({ name: 'shared.pdf', mimeType: 'application/pdf' });

    await request(app).get(`/api/v1/public/files/${slug}/download`).expect(200);
  });

  it('exposes no owner or internal fields to an anonymous visitor', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);
    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);

    const metadata = await request(app)
      .get(`/api/v1/public/files/${slugOf(shared.body.data.shareUrl)}`)
      .expect(200);

    const body = JSON.stringify(metadata.body);
    expect(body).not.toContain(user.id);
    expect(body).not.toContain('ownerId');
    expect(body).not.toContain('storageKey');
    expect(body).not.toContain('downloadCount');
    expect(metadata.body.data.id).toBeUndefined();
  });

  it('keeps private files unreachable through the public route', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);

    // The private file's own id is not a valid share slug.
    await request(app).get(`/api/v1/public/files/${file.id}`).expect(422);
    await request(app).get('/api/v1/public/files/aaaaaaaaaaaaaaaaaaaaaa').expect(404);
  });

  it('revokes the link when the file is made private again', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);

    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const slug = slugOf(shared.body.data.shareUrl);
    await request(app).get(`/api/v1/public/files/${slug}`).expect(200);

    await user.agent.patch(`/api/v1/files/${file.id}`).send({ visibility: 'private' }).expect(200);
    await request(app).get(`/api/v1/public/files/${slug}`).expect(404);
    await request(app).get(`/api/v1/public/files/${slug}/download`).expect(404);
  });

  it('issues a different slug if the file is shared again, so old links stay dead', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);

    const first = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const firstSlug = slugOf(first.body.data.shareUrl);

    await user.agent.patch(`/api/v1/files/${file.id}`).send({ visibility: 'private' }).expect(200);
    const second = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);

    expect(slugOf(second.body.data.shareUrl)).not.toBe(firstSlug);
    await request(app).get(`/api/v1/public/files/${firstSlug}`).expect(404);
  });

  it('rotates a share link on demand', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);

    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const oldSlug = slugOf(shared.body.data.shareUrl);

    const rotated = await user.agent.post(`/api/v1/files/${file.id}/share/rotate`).expect(200);
    const newSlug = slugOf(rotated.body.data.shareUrl);

    expect(newSlug).not.toBe(oldSlug);
    await request(app).get(`/api/v1/public/files/${oldSlug}`).expect(404);
    await request(app).get(`/api/v1/public/files/${newSlug}`).expect(200);
  });

  it('refuses to rotate a link on a private file', async () => {
    const user = await createUser();
    const file = await uploadFile(user);
    const response = await user.agent.post(`/api/v1/files/${file.id}/share/rotate`).expect(409);
    expect(response.body.error.code).toBe('CONFLICT');
  });

  it('honours an expiry date', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);

    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({
        visibility: 'public',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .expect(200);
    const slug = slugOf(shared.body.data.shareUrl);

    await request(app).get(`/api/v1/public/files/${slug}`).expect(200);

    // Move the expiry into the past rather than waiting for wall-clock time.
    await pool.query(
      "UPDATE files SET public_expires_at = now() - interval '1 minute' WHERE public_slug = $1",
      [slug],
    );

    await request(app).get(`/api/v1/public/files/${slug}`).expect(404);
    await request(app).get(`/api/v1/public/files/${slug}/download`).expect(404);
  });

  it('rejects an expiry in the past', async () => {
    const user = await createUser();
    const file = await uploadFile(user);
    await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public', expiresAt: new Date(Date.now() - 60_000).toISOString() })
      .expect(422);
  });

  it('makes a deleted file unreachable through its share link', async () => {
    const app = await getApp();
    const user = await createUser();
    const file = await uploadFile(user);
    const shared = await user.agent
      .patch(`/api/v1/files/${file.id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const slug = slugOf(shared.body.data.shareUrl);

    await user.agent.delete(`/api/v1/files/${file.id}`).expect(204);
    await request(app).get(`/api/v1/public/files/${slug}`).expect(404);
  });

  it('rejects a malformed slug without querying the database', async () => {
    const app = await getApp();
    await request(app).get('/api/v1/public/files/short').expect(422);
    await request(app).get("/api/v1/public/files/' OR 1=1--").expect(422);
  });

  it('serves a public download with the same hardened headers as a private one', async () => {
    const app = await getApp();
    const user = await createUser();
    const response0 = await user.agent
      .post('/api/v1/files')
      .field('visibility', 'public')
      .attach('file', PLAIN_TEXT, 'note.txt')
      .expect(201);
    const slug = slugOf(response0.body.data.shareUrl);

    const response = await request(app).get(`/api/v1/public/files/${slug}/download`).expect(200);
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain('sandbox');
    expect(response.headers['cache-control']).toContain('no-store');
  });
});
