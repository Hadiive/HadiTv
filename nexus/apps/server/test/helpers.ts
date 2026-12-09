import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import type { Ctx } from '../src/context.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://nexus:nexus@localhost:5432/nexus_test';

export async function resetDb() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;');
  await c.end();
}

export interface TestApp {
  app: FastifyInstance;
  ctx: Ctx;
  clock: { now: number };
  login(persona: 'owner' | 'sara' | 'omar' | 'lina'): Promise<{ token: string; userId: string }>;
  api(token: string, method: string, url: string, body?: unknown): Promise<{ status: number; json: any }>;
}

export async function createTestApp(env: Record<string, string> = {}): Promise<TestApp> {
  await resetDb();
  const clock = { now: Date.parse('2026-12-09T12:00:00Z') };
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB,
    APP_SECRET: Buffer.alloc(32, 7).toString('base64'),
    PUBLIC_URL: 'http://localhost:5173',
    BACKUP_DIR: path.join(os.tmpdir(), 'nexus-test-backups'),
    MEDIA_DIR: path.join(os.tmpdir(), 'nexus-test-media'),
    DEV_LOGIN: 'true',
    ENABLE_DEMO_CONTENT: 'true',
    LOG_LEVEL: 'silent',
    ...env,
  } as NodeJS.ProcessEnv);
  const { app, ctx } = await buildApp({ cfg, background: false, now: () => clock.now });
  await app.ready();
  const api = async (token: string, method: string, url: string, body?: unknown) => {
    const res = await app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json: unknown = null;
    try {
      json = res.json();
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, json };
  };
  const login = async (persona: 'owner' | 'sara' | 'omar' | 'lina') => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/dev', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ persona }) });
    const j = res.json();
    return { token: j.sessionToken as string, userId: j.user.id as string };
  };
  return { app, ctx, clock, login, api };
}
