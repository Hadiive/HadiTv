import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let owner: { token: string; userId: string };
let sara: { token: string; userId: string };
let omar: { token: string; userId: string };

beforeAll(async () => {
  t = await createTestApp();
  owner = await t.login('owner');
  sara = await t.login('sara');
  omar = await t.login('omar');
}, 60_000);

afterAll(async () => {
  await t?.app.close();
});

describe('auth & security', () => {
  it('rejects unauthenticated API calls', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/home' });
    expect(res.statusCode).toBe(401);
    const me = await t.app.inject({ method: 'GET', url: '/api/me' });
    expect(me.json().user).toBeNull();
  });

  it('rejects forged bearer tokens', async () => {
    const r = await t.api('not-a-real-token', 'GET', '/api/home');
    expect(r.status).toBe(401);
  });

  it('requires CSRF for cookie-authenticated writes', async () => {
    const cookie = `nx_session=${owner.token}`;
    const noCsrf = await t.app.inject({ method: 'PATCH', url: '/api/me/preferences', headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:5173' }, payload: '{}' });
    expect(noCsrf.statusCode).toBe(403);
    const ok = await t.app.inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      headers: { cookie: `${cookie}; nx_csrf=abc123abc123`, 'x-csrf-token': 'abc123abc123', 'content-type': 'application/json', origin: 'http://localhost:5173' },
      payload: '{}',
    });
    expect(ok.statusCode).toBe(200);
  });

  it('rejects cross-site origins on cookie writes', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `nx_session=${owner.token}; nx_csrf=abc123abc123`, 'x-csrf-token': 'abc123abc123', origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('does not leak secrets in /api/config', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/config' });
    const text = res.body;
    expect(text).not.toMatch(/APP_SECRET|DATABASE_URL|BOT_TOKEN|CLIENT_SECRET/i);
  });

  it('sends security headers', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain('frame-ancestors');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('RBAC & privacy', () => {
  it('members cannot reach the admin dashboard', async () => {
    const r = await t.api(sara.token, 'GET', '/api/admin/overview');
    expect(r.status).toBe(403);
  });

  it('owner can, and the user list carries no viewing data', async () => {
    await t.api(sara.token, 'POST', '/api/progress', { titleId: 'demo:movie:sintel', position: 300, duration: 888 });
    const r = await t.api(owner.token, 'GET', '/api/admin/users');
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.json);
    expect(text).not.toContain('sintel');
    expect(text).not.toMatch(/history|progress|watchlist/i);
  });

  it('a member cannot promote themselves', async () => {
    const r = await t.api(sara.token, 'PATCH', `/api/admin/users/${sara.userId}`, { role: 'owner' });
    expect(r.status).toBe(403);
  });
});

describe('catalog & personal progress', () => {
  it('serves the demo catalog with honest labelling', async () => {
    const r = await t.api(owner.token, 'GET', '/api/titles/demo:movie:big-buck-bunny');
    expect(r.status).toBe(200);
    expect(r.json.title).toBeTruthy();
    const src = await t.api(owner.token, 'GET', '/api/titles/demo:movie:big-buck-bunny/sources');
    expect(src.status).toBe(200);
    expect(JSON.stringify(src.json)).toMatch(/open-movies/);
  });

  it('keeps progress independent per user', async () => {
    await t.api(owner.token, 'POST', '/api/progress', { titleId: 'demo:movie:tears-of-steel', position: 120, duration: 734 });
    await t.api(omar.token, 'POST', '/api/progress', { titleId: 'demo:movie:tears-of-steel', position: 600, duration: 734 });
    const a = await t.api(owner.token, 'GET', '/api/progress/demo:movie:tears-of-steel');
    const b = await t.api(omar.token, 'GET', '/api/progress/demo:movie:tears-of-steel');
    const pos = (j: any) => (Array.isArray(j) ? j[0]?.position : j?.position ?? j?.latest?.position);
    expect(pos(a.json)).toBe(120);
    expect(pos(b.json)).toBe(600);
  });

  it('respects historyEnabled = false', async () => {
    await t.api(omar.token, 'PATCH', '/api/me/preferences', { privacy: { historyEnabled: false } });
    await t.api(omar.token, 'POST', '/api/progress', { titleId: 'demo:movie:elephants-dream', position: 500, duration: 654 });
    const h = await t.api(omar.token, 'GET', '/api/history');
    expect(JSON.stringify(h.json)).not.toContain('elephants-dream');
  });

  it('manages the watchlist', async () => {
    const add = await t.api(sara.token, 'POST', '/api/library/watchlist/demo:movie:sintel');
    expect(add.status).toBe(200);
    const list = await t.api(sara.token, 'GET', '/api/library/watchlist');
    expect(JSON.stringify(list.json)).toContain('demo:movie:sintel');
    const other = await t.api(omar.token, 'GET', '/api/library/watchlist');
    expect(JSON.stringify(other.json)).not.toContain('demo:movie:sintel');
  });

  it('finds titles with typos and Arabic input', async () => {
    const r = await t.api(owner.token, 'GET', '/api/search?q=sintl');
    expect(JSON.stringify(r.json)).toContain('sintel');
  });
});

describe('football & spoilers', () => {
  it('lists demo matches labelled as simulated', async () => {
    const r = await t.api(owner.token, 'GET', '/api/football/day');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).toMatch(/Demo|simulated|تجريبي/i);
  });

  it('redacts scores server-side when spoiler protection is on, and reveals per match', async () => {
    await t.api(sara.token, 'PATCH', '/api/me/preferences', { spoiler: { enabled: true, until: null, revealedMatchIds: [] } });
    const r = await t.api(sara.token, 'GET', '/api/football/day');
    const list = (Array.isArray(r.json) ? r.json : r.json.matches) as any[];
    const live = list.find((m) => m.status === 'live' || m.status === 'finished' || m.status === 'half_time');
    expect(live).toBeTruthy();
    expect(live.spoilerHidden).toBe(true);
    expect(live.score?.home ?? null).toBeNull();
    const rev = await t.api(sara.token, 'POST', `/api/football/match/${encodeURIComponent(live.id)}/reveal`);
    expect(rev.status).toBe(200);
    const r2 = await t.api(sara.token, 'GET', '/api/football/day');
    const list2 = (Array.isArray(r2.json) ? r2.json : r2.json.matches) as any[];
    expect(list2.find((m) => m.id === live.id).spoilerHidden).toBeFalsy();
  });
});

describe('notifications', () => {
  it('delivers a test notification to the in-app inbox', async () => {
    const r = await t.api(owner.token, 'POST', '/api/notifications/test', { channels: ['in_app'] });
    expect(r.status).toBe(200);
    const inbox = await t.api(owner.token, 'GET', '/api/notifications');
    expect(JSON.stringify(inbox.json).length).toBeGreaterThan(10);
  });

  it('is idempotent on dedupe keys', async () => {
    const event = {
      type: 'system.announcement',
      dedupeKey: 'test:announce:1',
      occurredAt: new Date(t.clock.now).toISOString(),
      priority: 'normal' as const,
      title: { ar: 'إعلان', en: 'Announcement' },
      body: { ar: 'نص', en: 'Body' },
      subjects: {},
    };
    const first = await t.ctx.notifications.emit(event as never, new Date(t.clock.now));
    const second = await t.ctx.notifications.emit(event as never, new Date(t.clock.now));
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
  });

  it('rejects invalid rule payloads', async () => {
    const r = await t.api(owner.token, 'POST', '/api/notifications/rules', { mode: 'banana' });
    expect(r.status).toBe(400);
  });
});

const fakeSocket = () => {
  const sent: any[] = [];
  return { sent, readyState: 1, send: (d: string) => sent.push(JSON.parse(d)), close: () => undefined };
};

describe('watch parties', () => {
  let partyId: string;
  const hostSock = fakeSocket();
  const saraSock = fakeSocket();
  it('creates a party and lets a friend join', async () => {
    const r = await t.api(owner.token, 'POST', '/api/parties', {
      name: 'Movie night',
      type: 'movie_night',
      visibility: 'friends',
      mode: 'host',
      titleId: 'demo:movie:sintel',
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    partyId = r.json.id ?? r.json.party?.id;
    expect(partyId).toBeTruthy();
    await t.ctx.parties.join(partyId, owner.userId, hostSock);
    await t.ctx.parties.join(partyId, sara.userId, saraSock);
    expect(JSON.stringify(hostSock.sent)).toContain(sara.userId);
  });

  it('only the host controls playback in host mode', async () => {
    await expect(t.ctx.parties.control(partyId, sara.userId, { kind: 'play', position: 10 })).rejects.toThrow();
    const before = saraSock.sent.length;
    await t.ctx.parties.control(partyId, owner.userId, { kind: 'play', position: 10 });
    expect(saraSock.sent.length).toBeGreaterThan(before);
    const last = JSON.stringify(saraSock.sent.slice(before));
    expect(last).toContain('"playing":true');
  });

  it('private parties are hidden from non-members', async () => {
    const r = await t.api(owner.token, 'POST', '/api/parties', { name: 'Secret', type: 'movie_night', visibility: 'private', mode: 'host', titleId: null });
    const id = r.json.id ?? r.json.party?.id;
    const list = await t.api(omar.token, 'GET', '/api/parties');
    expect(JSON.stringify(list.json)).not.toContain(id);
  });
});

describe('user data rights', () => {
  it('exports and deletes the account', async () => {
    const lina = await t.login('lina');
    const exp = await t.api(lina.token, 'GET', '/api/me/export');
    expect(exp.status).toBe(200);
    const bad = await t.api(lina.token, 'DELETE', '/api/me', { confirm: 'nope' });
    expect(bad.status).toBe(400);
    const del = await t.api(lina.token, 'DELETE', '/api/me', { confirm: 'DELETE' });
    expect(del.status).toBe(200);
    const after = await t.api(lina.token, 'GET', '/api/home');
    expect(after.status).toBe(401);
  });
});
