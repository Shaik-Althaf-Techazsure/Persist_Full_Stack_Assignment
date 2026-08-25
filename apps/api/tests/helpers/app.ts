import request, { type Agent } from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { migrateUp } from '../../src/db/migrate.js';

let app: Express | null = null;

export async function getApp(): Promise<Express> {
  if (!app) {
    await migrateUp();
    app = createApp();
  }
  return app;
}

/**
 * Wipes all data between tests while leaving the schema (and the applied
 * migration history) intact. Calls `getApp` first so the very first test does
 * not race the migration run.
 */
export async function resetDatabase(): Promise<void> {
  await getApp();
  await pool.query(
    'TRUNCATE users, files, refresh_tokens, storage_gc_queue RESTART IDENTITY CASCADE',
  );
}

export async function closeResources(): Promise<void> {
  await pool.end();
}

export interface TestUser {
  agent: Agent;
  id: string;
  email: string;
  accessToken: string;
}

let counter = 0;

/**
 * Registers a user and returns a supertest agent with the session cookies
 * already attached, so tests read as the flows they describe.
 */
export async function createUser(overrides: Partial<{ email: string; password: string; displayName: string }> = {}): Promise<TestUser> {
  const expressApp = await getApp();
  const agent = request.agent(expressApp);
  counter += 1;

  const email = overrides.email ?? `user${counter}.${Date.now()}@example.com`;
  const password = overrides.password ?? 'correct-horse-battery-staple';

  const response = await agent
    .post('/api/v1/auth/register')
    .send({ email, password, displayName: overrides.displayName ?? `User ${counter}` })
    .expect(201);

  return {
    agent,
    id: response.body.data.user.id,
    email,
    accessToken: response.body.data.accessToken,
  };
}
