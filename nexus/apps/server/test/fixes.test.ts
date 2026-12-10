import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema.js';
import { stableEventId } from '../src/providers/football/real.js';
import { createTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let owner: { token: string; userId: string };
let omar: { token: string; userId: string };

beforeAll(async () => {
  t = await createTestApp();
  owner = await t.login('owner');
  omar = await t.login('omar');
}, 60_000);
afterAll(async () => t?.app.close());

describe('regressions', () => {
  it('match event ids do not depend on list position', () => {
    const a = new Map<string, number>();
    const b = new Map<string, number>();
    const goal1 = [12, 0, 'goal', 5, 'Salem'];
    const goal2 = [70, 0, 'goal', 7, 'Ali'];
    const first = [stableEventId('fd:1', a, goal1), stableEventId('fd:1', a, goal2)];
    const reordered = [stableEventId('fd:1', b, goal2), stableEventId('fd:1', b, goal1)];
    expect(new Set(first)).toEqual(new Set(reordered));
    expect(stableEventId('fd:1', a, goal1)).not.toBe(first[0]); // identical second event gets a suffix
  });

  it('unread=false is not coerced to true', async () => {
    await t.api(owner.token, 'POST', '/api/notifications/test', { channels: ['in_app'] });
    await t.api(owner.token, 'POST', '/api/notifications/read', { ids: 'all' });
    const all = await t.api(owner.token, 'GET', '/api/notifications?unread=false');
    const unread = await t.api(owner.token, 'GET', '/api/notifications?unread=true');
    expect(all.json.items.length).toBeGreaterThan(0);
    expect(unread.json.items.length).toBe(0);
  });

  it('a non-member cannot set the source flag of a party', async () => {
    const r = await t.api(owner.token, 'POST', '/api/parties', { name: 'x', type: 'movie_night', visibility: 'friends', mode: 'host', titleId: null });
    await expect(t.ctx.parties.setSource(r.json.id, omar.userId, false)).rejects.toThrow();
  });

  it('the host can make a member co-host, who can then control playback', async () => {
    const sock = () => ({ readyState: 1, send: () => undefined, close: () => undefined }) as never;
    const r = await t.api(owner.token, 'POST', '/api/parties', { name: 'co', type: 'movie_night', visibility: 'friends', mode: 'host', titleId: 'demo:movie:sintel' });
    const id = r.json.id as string;
    await t.ctx.parties.join(id, owner.userId, sock());
    await t.ctx.parties.join(id, omar.userId, sock());
    await expect(t.ctx.parties.control(id, omar.userId, { kind: 'play', position: 1 })).rejects.toThrow();
    await expect(t.ctx.parties.setRole(id, omar.userId, owner.userId, 'cohost')).rejects.toThrow(); // only the host assigns
    await t.ctx.parties.setRole(id, owner.userId, omar.userId, 'cohost');
    await t.ctx.parties.control(id, omar.userId, { kind: 'play', position: 1 });
    await t.ctx.parties.setRole(id, owner.userId, omar.userId, 'member');
    await expect(t.ctx.parties.control(id, omar.userId, { kind: 'pause', position: 2 })).rejects.toThrow();
  });

  it('search history has its own switch, and turning it off forgets saved searches', async () => {
    await t.api(omar.token, 'GET', '/api/search?q=sintel');
    expect((await t.api(omar.token, 'GET', '/api/search/recent')).json.length).toBeGreaterThan(0);
    await t.api(omar.token, 'PATCH', '/api/me/preferences', { privacy: { searchHistoryEnabled: false } });
    expect((await t.api(omar.token, 'GET', '/api/search/recent')).json.length).toBe(0);
    await t.api(omar.token, 'GET', '/api/search?q=bunny');
    expect((await t.api(omar.token, 'GET', '/api/search/recent')).json.length).toBe(0);
    const prefs = (await t.api(omar.token, 'GET', '/api/me/preferences')).json;
    expect(prefs.privacy.historyEnabled).toBe(true); // watch history untouched
  });

  it('a platform moderator can kick and end a party they do not host; a member cannot', async () => {
    const lina = await t.login('lina');
    const sock = () => ({ readyState: 1, send: () => undefined, close: () => undefined }) as never;
    const r = await t.api(owner.token, 'POST', '/api/parties', { name: 'mod', type: 'movie_night', visibility: 'friends', mode: 'host', titleId: 'demo:movie:sintel' });
    const id = r.json.id as string;
    await t.ctx.parties.join(id, owner.userId, sock());
    await t.ctx.parties.join(id, omar.userId, sock());
    await expect(t.ctx.parties.end(id, omar.userId)).rejects.toThrow();
    await t.ctx.parties.kick(id, lina.userId, omar.userId);
    await t.ctx.parties.end(id, lina.userId);
    expect((await t.ctx.parties.get(id)).status).toBe('ended');
  });

  it('digest items are bundled and delivered, not lost', async () => {
    // Put omar in football digest mode, then emit a football event that routes to the digest.
    await t.api(omar.token, 'PATCH', '/api/notifications/settings', { deliveryMode: { football: 'digest' }, footballScope: 'all', types: { 'football.kickoff': { enabled: true, channels: ['in_app'] } } });
    await t.ctx.notifications.emit({
      type: 'football.kickoff',
      dedupeKey: 'fixtest:kickoff:1',
      occurredAt: new Date().toISOString(),
      title: { ar: 'بداية المباراة', en: 'Kick-off' },
      body: { ar: 'أ × ب', en: 'A v B' },
      subjects: { teamIds: ['x', 'y'], matchId: 'demo:fix:1' },
      audience: [omar.userId],
    });
    const before = await t.ctx.db.select().from(s.notifications).where(eq(s.notifications.userId, omar.userId));
    expect(before.some((n) => n.status === 'digest')).toBe(true);
    // 23:30 Riyadh — after the 21:00 fallback digest time.
    await t.ctx.notifications.processDigests(new Date('2026-12-09T20:30:00Z'));
    const after = await t.ctx.db.select().from(s.notifications).where(eq(s.notifications.userId, omar.userId));
    expect(after.some((n) => n.type === 'football.daily_digest' && n.status === 'sent')).toBe(true);
    expect(after.some((n) => n.status === 'digest')).toBe(false);
  });
});
