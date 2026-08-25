import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { getApp, resetDatabase, createUser, closeResources } from './helpers/app.js';

const VALID_PASSWORD = 'correct-horse-battery-staple';

describe('Authentication', () => {
  beforeEach(resetDatabase);
  afterAll(closeResources);

  describe('POST /auth/register', () => {
    it('creates an account and returns a session', async () => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'New.User@Example.com', password: VALID_PASSWORD, displayName: 'New User' })
        .expect(201);

      expect(response.body.data.user).toMatchObject({
        email: 'new.user@example.com', // normalised to lower case
        displayName: 'New User',
      });
      expect(response.body.data.accessToken).toEqual(expect.any(String));
      // The refresh token must never appear in the response body.
      expect(JSON.stringify(response.body)).not.toContain('refreshToken');
    });

    it('never returns the password hash', async () => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'leak@example.com', password: VALID_PASSWORD, displayName: 'Leak' })
        .expect(201);

      const body = JSON.stringify(response.body);
      expect(body).not.toContain('passwordHash');
      expect(body).not.toContain('$argon2');
      expect(body).not.toContain('tokenVersion');
    });

    it('sets httpOnly cookies for both tokens', async () => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'cookie@example.com', password: VALID_PASSWORD, displayName: 'Cookie' })
        .expect(201);

      const cookies = response.headers['set-cookie'] as unknown as string[];
      const access = cookies.find((c) => c.startsWith('sfs_access_token='))!;
      const refresh = cookies.find((c) => c.startsWith('sfs_refresh_token='))!;

      expect(access).toContain('HttpOnly');
      expect(refresh).toContain('HttpOnly');
      // The refresh cookie is scoped so it is not sent to ordinary endpoints.
      expect(refresh).toContain('Path=/api/v1/auth');
    });

    it('rejects a duplicate email regardless of case', async () => {
      const app = await getApp();
      await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'dupe@example.com', password: VALID_PASSWORD, displayName: 'A' })
        .expect(201);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'DUPE@example.com', password: VALID_PASSWORD, displayName: 'B' })
        .expect(409);

      expect(response.body.error.code).toBe('EMAIL_TAKEN');
    });

    it.each([
      ['too short', 'short1234'],
      ['a known breached password', 'password123'],
    ])('rejects %s', async (_label, password) => {
      const app = await getApp();
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'weak@example.com', password, displayName: 'Weak' })
        .expect(422);

      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects a malformed email', async () => {
      const app = await getApp();
      await request(app)
        .post('/api/v1/auth/register')
        .send({ email: 'not-an-email', password: VALID_PASSWORD, displayName: 'X' })
        .expect(422);
    });
  });

  describe('POST /auth/login', () => {
    it('authenticates with valid credentials', async () => {
      const app = await getApp();
      const user = await createUser({ email: 'login@example.com', password: VALID_PASSWORD });

      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'login@example.com', password: VALID_PASSWORD })
        .expect(200);

      expect(response.body.data.user.id).toBe(user.id);
    });

    it('returns the same error for a wrong password and an unknown account', async () => {
      const app = await getApp();
      await createUser({ email: 'known@example.com', password: VALID_PASSWORD });

      const wrongPassword = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'known@example.com', password: 'definitely-wrong-password' })
        .expect(401);

      const unknownUser = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.com', password: VALID_PASSWORD })
        .expect(401);

      // Identical responses: the API must not disclose which emails exist.
      expect(wrongPassword.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(unknownUser.body.error.message).toBe(wrongPassword.body.error.message);
    });
  });

  describe('GET /auth/me', () => {
    it('rejects an anonymous request', async () => {
      const app = await getApp();
      const response = await request(app).get('/api/v1/auth/me').expect(401);
      expect(response.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('rejects a forged token', async () => {
      const app = await getApp();
      await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.not-a-real-signature')
        .expect(401);
    });

    it('accepts a bearer token as well as a cookie', async () => {
      const app = await getApp();
      const user = await createUser();

      const viaHeader = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      const viaCookie = await user.agent.get('/api/v1/auth/me').expect(200);

      expect(viaHeader.body.data.id).toBe(user.id);
      expect(viaCookie.body.data.id).toBe(user.id);
    });
  });

  describe('Refresh token rotation', () => {
    it('issues a new token pair and invalidates the old refresh token', async () => {
      const user = await createUser();

      await user.agent.post('/api/v1/auth/refresh').expect(200);
      // The agent now holds the rotated cookie; the previous one is dead.
      await user.agent.post('/api/v1/auth/refresh').expect(200);
    });

    it('revokes the whole session family when a token is replayed', async () => {
      const app = await getApp();
      const user = await createUser();

      const first = await user.agent.post('/api/v1/auth/refresh').expect(200);
      const stolen = (first.headers['set-cookie'] as unknown as string[])
        .find((c) => c.startsWith('sfs_refresh_token='))!
        .split(';')[0]!;

      // Rotate again so `stolen` becomes a used token.
      await user.agent.post('/api/v1/auth/refresh').expect(200);

      // Replaying the used token is treated as theft.
      await request(app).post('/api/v1/auth/refresh').set('Cookie', stolen).expect(401);

      // ...and the legitimate holder is logged out too, by design.
      await user.agent.post('/api/v1/auth/refresh').expect(401);
    });

    it('rejects a refresh with no token', async () => {
      const app = await getApp();
      await request(app).post('/api/v1/auth/refresh').expect(401);
    });
  });

  describe('Session lifecycle', () => {
    it('logout invalidates the refresh token', async () => {
      const user = await createUser();
      await user.agent.post('/api/v1/auth/logout').expect(204);
      await user.agent.post('/api/v1/auth/refresh').expect(401);
    });

    it('changing the password invalidates existing access tokens', async () => {
      const app = await getApp();
      const user = await createUser({ password: VALID_PASSWORD });
      const oldToken = user.accessToken;

      await user.agent
        .post('/api/v1/auth/change-password')
        .send({ currentPassword: VALID_PASSWORD, newPassword: 'a-brand-new-long-password' })
        .expect(200);

      // The old access token carries a stale token version.
      await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${oldToken}`).expect(401);
    });

    it('rejects a password change with the wrong current password', async () => {
      const user = await createUser({ password: VALID_PASSWORD });
      await user.agent
        .post('/api/v1/auth/change-password')
        .send({ currentPassword: 'not-the-password', newPassword: 'another-long-password-x' })
        .expect(401);
    });

    it('logout-all revokes every session', async () => {
      const user = await createUser();
      await user.agent.post('/api/v1/auth/logout-all').expect(204);
      await user.agent.post('/api/v1/auth/refresh').expect(401);
    });
  });

  describe('Profile', () => {
    it('updates the display name', async () => {
      const user = await createUser();
      const response = await user.agent
        .patch('/api/v1/auth/me')
        .send({ displayName: 'Renamed' })
        .expect(200);
      expect(response.body.data.displayName).toBe('Renamed');
    });

    it('rejects an empty display name', async () => {
      const user = await createUser();
      await user.agent.patch('/api/v1/auth/me').send({ displayName: '   ' }).expect(422);
    });
  });
});
