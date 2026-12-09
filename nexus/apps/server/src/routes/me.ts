import type { FastifyInstance } from 'fastify';
import { and, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { parse, requireUser, SESSION_COOKIE } from '../auth/guard.js';
import { assertPublicUrl, fetchJson } from '../lib/http.js';
import { badRequest, notFound } from '../lib/errors.js';
import { avatarUrl } from '../services/users.js';
import type { RealDebridProvider } from '../providers/streams/personal.js';

export function meRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/me/preferences', async (req) => ctx.users.getPreferences(requireUser(req).id));

  app.patch('/api/me/preferences', async (req) => {
    const u = requireUser(req);
    return ctx.users.updatePreferences(u.id, req.body);
  });

  /** Onboarding: language, interests, teams, notification preset, privacy — in one call. */
  app.post('/api/me/onboarding', async (req) => {
    const u = req.user;
    if (!u) throw badRequest('login required');
    const body = parse(
      z.object({
        preferences: z.record(z.string(), z.unknown()).optional(),
        teams: z.array(z.object({ id: z.string().max(80), name: z.string().max(100), crest: z.string().max(300).nullable().optional() })).max(20).default([]),
        competitions: z.array(z.object({ id: z.string().max(80), name: z.string().max(100) })).max(20).default([]),
        notificationPreset: z.enum(['essential', 'balanced', 'everything', 'none']).default('balanced'),
      }),
      req.body,
    );
    if (body.preferences) await ctx.users.updatePreferences(u.id, body.preferences);
    for (const t of body.teams) await ctx.football.follow(u.id, 'team', t.id, t.name, t.crest);
    for (const c of body.competitions) await ctx.football.follow(u.id, 'competition', c.id, c.name);
    const { EVENT_TYPES } = await import('@nexus/shared');
    const types: Record<string, { enabled: boolean; channels: Array<'in_app' | 'discord_dm' | 'web_push'> }> = {};
    for (const e of EVENT_TYPES) {
      if (e.mandatory) continue;
      const enabled =
        body.notificationPreset === 'everything' ? true : body.notificationPreset === 'none' ? false : body.notificationPreset === 'essential' ? e.priority === 'high' || e.id.includes('invite') : e.defaultEnabled;
      types[e.id] = { enabled, channels: [...e.defaultChannels] };
    }
    await ctx.notifications.updateSettings(u.id, { types, allOptionalDisabled: body.notificationPreset === 'none' });
    await ctx.users.completeOnboarding(u.id);
    return { ok: true };
  });

  app.get('/api/me/export', async (req, reply) => {
    const u = requireUser(req);
    const data = await ctx.users.exportData(u.id);
    reply.header('content-disposition', `attachment; filename="nexus-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return data;
  });

  app.delete('/api/me', async (req, reply) => {
    const u = requireUser(req);
    parse(z.object({ confirm: z.literal('DELETE') }), req.body);
    await ctx.users.deleteAccount(u.id, u.id);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ---------- friends (platform members) ----------

  app.get('/api/friends', async (req) => {
    const u = requireUser(req);
    const rows = await ctx.db.select({ id: s.users.id, displayName: s.users.displayName, discordId: s.users.discordId, avatar: s.users.avatar }).from(s.users).where(and(eq(s.users.status, 'active'), ne(s.users.id, u.id)));
    const following = new Set((await ctx.db.select({ f: s.friendFollows.friendId }).from(s.friendFollows).where(eq(s.friendFollows.userId, u.id))).map((r) => r.f));
    const online = new Set(ctx.hub.online());
    const out = [];
    for (const r of rows) {
      const prefs = await ctx.users.getPreferences(r.id);
      out.push({ id: r.id, displayName: r.displayName, avatarUrl: avatarUrl(r), following: following.has(r.id), online: prefs.privacy.showActivity ? online.has(r.id) : null });
    }
    return out;
  });

  app.post('/api/friends/:id/follow', async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    if (id === u.id) throw badRequest('cannot follow yourself');
    const target = await ctx.users.byId(id);
    if (!target || target.status !== 'active') throw notFound('user');
    await ctx.db.insert(s.friendFollows).values({ userId: u.id, friendId: id }).onConflictDoNothing();
    return { ok: true };
  });

  app.delete('/api/friends/:id/follow', async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    await ctx.db.delete(s.friendFollows).where(and(eq(s.friendFollows.userId, u.id), eq(s.friendFollows.friendId, id)));
    return { ok: true };
  });

  app.get('/api/friends/watching', async (req) => {
    const u = requireUser(req);
    return ctx.parties.friendsWatching(u.id, async (uid) => (await ctx.users.getPreferences(uid)).privacy);
  });

  // ---------- personal providers ----------

  app.get('/api/me/providers', async (req) => {
    const u = requireUser(req);
    const creds = await ctx.db.select({ provider: s.userProviderCredentials.provider, label: s.userProviderCredentials.label, createdAt: s.userProviderCredentials.createdAt }).from(s.userProviderCredentials).where(eq(s.userProviderCredentials.userId, u.id));
    const addons = await ctx.db.select({ id: s.userAddons.id, name: s.userAddons.name, enabled: s.userAddons.enabled, resources: s.userAddons.resources, createdAt: s.userAddons.createdAt }).from(s.userAddons).where(eq(s.userAddons.userId, u.id));
    // Secrets are never returned — only that they exist.
    return { credentials: creds, addons, realDebridEnabled: ctx.providers.isActive('real-debrid'), addonsEnabled: ctx.providers.isActive('stremio-addons') };
  });

  app.put('/api/me/providers/real-debrid', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    if (!ctx.providers.isActive('real-debrid')) throw badRequest('Real-Debrid integration is disabled by the admin');
    const { token, acceptTerms } = parse(z.object({ token: z.string().min(20).max(200), acceptTerms: z.literal(true) }), req.body);
    const rd = ctx.providers.get<RealDebridProvider>('real-debrid')!;
    let info;
    try {
      info = await rd.verify(token);
    } catch {
      throw badRequest('Real-Debrid rejected this token');
    }
    void acceptTerms;
    await ctx.db
      .insert(s.userProviderCredentials)
      .values({ userId: u.id, provider: 'real-debrid', secret: ctx.box.seal(token), label: info.username })
      .onConflictDoUpdate({ target: [s.userProviderCredentials.userId, s.userProviderCredentials.provider], set: { secret: ctx.box.seal(token), label: info.username, createdAt: new Date() } });
    await ctx.audit.log('security', 'provider.credential.saved', { actorId: u.id, target: 'real-debrid' });
    return { ok: true, account: { username: info.username, type: info.type, expiration: info.expiration } };
  });

  app.delete('/api/me/providers/:provider', async (req) => {
    const u = requireUser(req);
    const { provider } = req.params as { provider: string };
    await ctx.db.delete(s.userProviderCredentials).where(and(eq(s.userProviderCredentials.userId, u.id), eq(s.userProviderCredentials.provider, provider)));
    await ctx.audit.log('security', 'provider.credential.removed', { actorId: u.id, target: provider });
    return { ok: true };
  });

  app.get('/api/me/providers/real-debrid/downloads', async (req) => {
    const u = requireUser(req);
    const rd = ctx.providers.get<RealDebridProvider>('real-debrid');
    if (!rd || !ctx.providers.isActive('real-debrid')) return [];
    const list = await ctx.providers.call('real-debrid', () => rd.downloads(u.id));
    return list.map((d) => ({ id: d.id, filename: d.filename, size: d.filesize, mimeType: d.mimeType, url: d.download, streamable: d.streamable === 1 }));
  });

  app.post('/api/me/addons', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    if (!ctx.providers.isActive('stremio-addons')) throw badRequest('Addons are disabled by the admin');
    const { manifestUrl } = parse(z.object({ manifestUrl: z.string().url().max(1000) }), req.body);
    const normalized = manifestUrl.replace(/^stremio:\/\//, 'https://');
    if (!/\/manifest\.json(\?.*)?$/.test(normalized)) throw badRequest('URL must point to manifest.json');
    await assertPublicUrl(normalized);
    const manifest = await fetchJson<{ id?: string; name?: string; resources?: Array<string | { name: string }> }>(normalized, { untrusted: true, timeoutMs: 8000, maxBytes: 500_000 }).catch(() => null);
    if (!manifest?.name) throw badRequest('Could not read the addon manifest');
    const resources = (manifest.resources ?? []).map((r) => (typeof r === 'string' ? r : r.name)).filter((r) => typeof r === 'string').slice(0, 10);
    const count = await ctx.db.select({ id: s.userAddons.id }).from(s.userAddons).where(eq(s.userAddons.userId, u.id));
    if (count.length >= 20) throw badRequest('addon limit reached');
    const [row] = await ctx.db.insert(s.userAddons).values({ userId: u.id, manifestUrl: ctx.box.seal(normalized), name: manifest.name.slice(0, 80), resources }).returning({ id: s.userAddons.id, name: s.userAddons.name, resources: s.userAddons.resources });
    return row;
  });

  app.patch('/api/me/addons/:id', async (req) => {
    const u = requireUser(req);
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    await ctx.db.update(s.userAddons).set({ enabled }).where(and(eq(s.userAddons.id, (req.params as { id: string }).id), eq(s.userAddons.userId, u.id)));
    return { ok: true };
  });

  app.delete('/api/me/addons/:id', async (req) => {
    const u = requireUser(req);
    await ctx.db.delete(s.userAddons).where(and(eq(s.userAddons.id, (req.params as { id: string }).id), eq(s.userAddons.userId, u.id)));
    return { ok: true };
  });
}
