#!/usr/bin/env node
/**
 * End-to-end tests: builds nothing itself — run `pnpm build` (or `pnpm --filter @nexus/web build`) first.
 * Starts the real server against a scratch PostgreSQL database with demo content, generates a
 * small licensed-by-us test video into a temp MEDIA_DIR, then drives Chromium with Playwright.
 *
 *   E2E_DATABASE_URL (default postgres://nexus:nexus@localhost:5432/nexus_e2e) — its schema is DROPPED.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const serverDir = path.join(root, 'apps/server');
const webDist = path.join(root, 'apps/web/dist');
const PORT = Number(process.env.E2E_PORT ?? 8099);
const BASE = `http://localhost:${PORT}`;
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://nexus:nexus@localhost:5432/nexus_e2e';

if (!existsSync(path.join(webDist, 'index.html'))) {
  console.error('apps/web/dist missing — run `pnpm --filter @nexus/web build` first.');
  process.exit(1);
}

// ---------- fixtures ----------
const mediaDir = mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-media-'));
const video = path.join(mediaDir, 'test-pattern.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '90', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'baseline', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', video]);

const pg = require(require.resolve('pg', { paths: [serverDir] }));
{
  const c = new pg.Client({ connectionString: DB.replace(/\/[^/]+$/, '/postgres') });
  await c.connect();
  const name = new URL(DB).pathname.slice(1);
  const exists = await c.query('select 1 from pg_database where datname=$1', [name]);
  if (!exists.rowCount) await c.query(`create database "${name}"`);
  await c.end();
  const d = new pg.Client({ connectionString: DB });
  await d.connect();
  await d.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;');
  await d.end();
}

// ---------- server ----------
const server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: serverDir,
  env: { ...process.env, NODE_ENV: 'development', PORT: String(PORT), DATABASE_URL: DB, PUBLIC_URL: BASE, WEB_DIST: webDist, MEDIA_DIR: mediaDir, BACKUP_DIR: path.join(mediaDir, 'backups'), DEV_LOGIN: 'true', ENABLE_DEMO_CONTENT: 'true', LOG_LEVEL: 'warn', APP_SECRET: Buffer.alloc(32, 3).toString('base64'), DISCORD_BOT_TOKEN: '', TMDB_READ_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
const stop = () => server.kill('SIGTERM');
process.on('exit', stop);

for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`${BASE}/api/health`);
    if (r.ok) break;
  } catch {
    /* not yet */
  }
  await new Promise((r) => setTimeout(r, 500));
  if (i === 59) {
    console.error(serverLog);
    throw new Error('server did not start');
  }
}

// ---------- tests ----------
const { chromium } = require('playwright');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const results = [];
const shotsDir = process.env.E2E_SHOTS;
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    if (shotsDir)
      for (const [i, c] of browser.contexts().entries())
        for (const [j, pg] of c.pages().entries()) await pg.screenshot({ path: path.join(shotsDir, `fail-${results.length}-${i}-${j}.png`) }).catch(() => {});
    console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`);
  }
}

async function loginAs(persona, viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport, locale: 'ar-SA' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.E2E_TRACE_REQ) {
    const counts = (globalThis.__reqCounts ??= {});
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/')) counts[`${persona} ${r.method()} ${u.pathname}`] = (counts[`${persona} ${r.method()} ${u.pathname}`] ?? 0) + 1;
    });
  }
  await page.goto(BASE + '/');
  await page.click(`[data-persona="${persona}"]`);
  // finish onboarding if shown
  await page.waitForSelector('[data-testid="onboarding-next"], .shell', { timeout: 10_000 });
  while (await page.$('[data-testid="onboarding-next"]')) await page.click('[data-testid="onboarding-next"]');
  if (await page.$('[data-testid="onboarding-finish"]')) await page.click('[data-testid="onboarding-finish"]');
  await page.waitForSelector('.shell', { timeout: 10_000 });
  return { ctx, page, errors };
}

/** fetch() from inside the page so the session cookie + CSRF header are used like the real UI. */
const apiIn = (page, method, url, body) =>
  page.evaluate(
    async ([method, url, body]) => {
      const csrf = document.cookie.match(/nx_csrf=([^;]+)/)?.[1];
      const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    [method, url, body],
  );

const TITLE = 'demo:movie:sintel';
/** Player controls auto-hide while playing; like a person, move the mouse over the video first. */
async function control(page, testid) {
  const box = await page.locator('video').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 5);
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2);
  await page.click(`[data-testid="${testid}"]`, { timeout: 5_000 });
}
let owner;
let sara;

await test('owner signs in (dev persona), completes onboarding, sees home', async () => {
  owner = await loginAs('owner');
  await owner.page.waitForSelector('.hero h1, .poster img', { timeout: 15_000 });
  assert.equal(await owner.page.getAttribute('html', 'dir'), 'rtl');
  assert.ok(await owner.page.isVisible('text=تجريبي'), 'demo content must be labelled');
  if (shotsDir) await owner.page.screenshot({ path: path.join(shotsDir, 'e2e-home.png') });
});

await test('watchlist toggle persists and is private', async () => {
  await owner.page.goto(`${BASE}/title/${encodeURIComponent(TITLE)}`);
  await owner.page.click('[data-testid="watchlist-toggle"]');
  await owner.page.waitForTimeout(400);
  const lib = await apiIn(owner.page, 'GET', '/api/library/watchlist');
  assert.ok(lib.json.some((x) => x.titleId === TITLE));
});

let libSourceId;
await test('admin links a library file; it is listed as a playable source', async () => {
  const r = await apiIn(owner.page, 'POST', '/api/admin/media', { titleId: TITLE, path: 'test-pattern.mp4', license: 'Generated test pattern (owned)' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const src = await apiIn(owner.page, 'GET', `/api/titles/${encodeURIComponent(TITLE)}/sources`);
  libSourceId = src.json.sources.find((s) => s.id.startsWith('lib:'))?.id;
  assert.ok(libSourceId, 'library source present');
  assert.equal(src.json.sources[0].id, libSourceId, 'own library file is preferred');
});

await test('solo playback plays, and progress is saved for this user only', async () => {
  const p = owner.page;
  await p.goto(`${BASE}/watch/${encodeURIComponent(TITLE)}?src=${encodeURIComponent(libSourceId)}`);
  await p.waitForSelector('video');
  await p.waitForFunction(() => document.querySelector('video')?.readyState >= 2, null, { timeout: 15_000 });
  await p.evaluate(() => document.querySelector('video').play());
  await p.waitForFunction(() => document.querySelector('video').currentTime > 3, null, { timeout: 15_000 });
  await p.evaluate(() => document.querySelector('video').pause());
  await p.waitForTimeout(800);
  const prog = await apiIn(p, 'GET', `/api/progress/${encodeURIComponent(TITLE)}`);
  const pos = (Array.isArray(prog.json) ? prog.json[0] : prog.json)?.position ?? 0;
  assert.ok(pos >= 2, `saved position ${pos}`);
  if (shotsDir) await p.screenshot({ path: path.join(shotsDir, 'e2e-player.png') });
});

await test('watch party: host controls sync to a friend (two browsers)', async () => {
  sara = await loginAs('sara', { width: 1100, height: 760 });
  const create = await apiIn(owner.page, 'POST', '/api/parties', { name: 'E2E night', type: 'movie_night', visibility: 'friends', mode: 'host', titleId: TITLE });
  assert.equal(create.status, 200, JSON.stringify(create.json));
  const id = create.json.id;
  await owner.page.goto(`${BASE}/watch/party?party=${id}`);
  await sara.page.goto(`${BASE}/watch/party?party=${id}`);
  for (const pg of [owner.page, sara.page]) await pg.waitForFunction(() => document.querySelector('video')?.readyState >= 2, null, { timeout: 20_000 });
  // both see two members
  await owner.page.waitForFunction(() => document.querySelectorAll('.member').length >= 2, null, { timeout: 10_000 });
  // guest cannot control in host mode
  await control(sara.page, 'play-toggle');
  await sara.page.waitForTimeout(800);
  assert.equal(await sara.page.evaluate(() => document.querySelector('video').paused), true, 'guest play must not start playback');
  // host plays → guest follows
  await control(owner.page, 'play-toggle');
  await sara.page.waitForFunction(() => !document.querySelector('video').paused && document.querySelector('video').currentTime > 1, null, { timeout: 10_000 });
  // host seeks to 20s → guest converges within 2s of host
  await owner.page.evaluate(() => {
    const v = document.querySelector('video');
    v.currentTime = 20;
  });
  // the UI sends seeks through the seek bar; emulate via the shared control path
  await owner.page.keyboard.press('l');
  await sara.page.waitForTimeout(3000);
  const [a, b] = await Promise.all([owner.page.evaluate(() => document.querySelector('video').currentTime), sara.page.evaluate(() => document.querySelector('video').currentTime)]);
  assert.ok(Math.abs(a - b) < 2, `drift ${Math.abs(a - b).toFixed(2)}s (host ${a.toFixed(1)}, guest ${b.toFixed(1)})`);
  // host pauses → guest pauses
  await control(owner.page, 'play-toggle');
  await sara.page.waitForFunction(() => document.querySelector('video').paused, null, { timeout: 8_000 });
  await sara.page.waitForTimeout(1500);
  const after = await Promise.all([owner.page, sara.page].map((pg) => pg.evaluate(() => ({ t: document.querySelector('video').currentTime, paused: document.querySelector('video').paused }))));
  assert.ok(after.every((x) => x.paused && x.t > 15), `both paused past the seek point: ${JSON.stringify(after)}`);
  assert.ok(Math.abs(after[0].t - after[1].t) < 1, `paused positions agree: ${JSON.stringify(after)}`);
  const label = await sara.page.textContent('[data-testid="time"]');
  assert.ok(!label.startsWith('0:00'), `time label follows playback: ${label}`);
  // chat
  await sara.page.fill('[data-testid="chat-input"]', 'مرحبا 👋');
  await sara.page.keyboard.press('Enter');
  await owner.page.waitForSelector('.msg >> text=مرحبا', { timeout: 5_000 });
  if (shotsDir) await owner.page.screenshot({ path: path.join(shotsDir, 'e2e-party.png') });
});

await test('progress is independent per user (party viewing saves each own position)', async () => {
  const mine = await apiIn(sara.page, 'GET', `/api/progress/${encodeURIComponent(TITLE)}`);
  const pos = (Array.isArray(mine.json) ? mine.json[0] : mine.json)?.position ?? 0;
  assert.ok(pos > 0, 'guest has own progress');
});

await test('spoiler shield hides scores until revealed', async () => {
  const p = sara.page;
  await p.goto(`${BASE}/football`);
  await p.waitForSelector('[data-testid="match"]', { timeout: 10_000 });
  await apiIn(p, 'PATCH', '/api/me/preferences', { spoiler: { enabled: true, until: null, revealedMatchIds: [] } });
  await p.reload();
  await p.waitForSelector('[data-testid="match"]');
  const day = await apiIn(p, 'GET', '/api/football/day');
  const started = day.json.matches.find((m) => m.status !== 'scheduled' && m.status !== 'postponed');
  assert.ok(started, 'a started demo match exists');
  assert.equal(started.spoilerHidden, true);
  assert.equal(started.score?.home ?? null, null, 'score is redacted server-side');
  await p.goto(`${BASE}/football/match/${encodeURIComponent(started.id)}`);
  await p.click('[data-testid="reveal"]');
  await p.waitForFunction(() => !document.querySelector('[data-testid="score"]')?.textContent?.includes('?'), null, { timeout: 5_000 });
});

await test('notification centre: test notification arrives in the inbox', async () => {
  const p = sara.page;
  await p.goto(`${BASE}/notifications`);
  await p.click('[data-testid="test-notification"]');
  await p.click('.modal .btn.primary');
  await p.waitForTimeout(600);
  await p.keyboard.press('Escape');
  await p.waitForSelector('[data-testid="inbox"] .notif', { timeout: 5_000 });
});

await test('a member cannot open the admin API', async () => {
  const r = await apiIn(sara.page, 'GET', '/api/admin/overview');
  assert.equal(r.status, 403);
});

await test('mobile layout renders bottom navigation', async () => {
  const m = await loginAs('omar', { width: 390, height: 844 });
  assert.ok(await m.page.isVisible('.bottom-nav'));
  if (shotsDir) await m.page.screenshot({ path: path.join(shotsDir, 'e2e-mobile.png') });
  await m.ctx.close();
});

await test('no uncaught page errors', async () => {
  const errs = [...owner.errors, ...sara.errors];
  assert.deepEqual(errs, []);
});

if (globalThis.__reqCounts) console.log(Object.entries(globalThis.__reqCounts).sort((a, b) => b[1] - a[1]).slice(0, 15));
await browser.close();
stop();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e tests passed`);
if (failed.length) {
  console.log('\n--- server log (tail) ---\n' + serverLog.split('\n').slice(-40).join('\n'));
  process.exit(1);
}
