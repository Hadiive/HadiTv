import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, gte, ilike, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createReadStream, existsSync } from 'node:fs';
import { canAssignRole, can, ROLES } from '@nexus/shared';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { parse, requirePerm } from '../auth/guard.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { shortCode } from '../lib/crypto.js';
import { avatarUrl } from '../services/users.js';
import { announcementSchema } from '../services/guild.js';

export function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  // ---------- overview ----------
  app.get('/api/admin/overview', async (req) => {
    requirePerm(req, 'admin.view');
    const since = new Date(Date.now() - 86_400_000);
    const [users, active, pending, parties, partiesToday] = await Promise.all([
      ctx.db.select({ c: count() }).from(s.users),
      ctx.db.select({ c: count() }).from(s.users).where(gte(s.users.lastSeenAt, since)),
      ctx.db.select({ c: count() }).from(s.users).where(eq(s.users.status, 'pending')),
      ctx.db.select({ c: count() }).from(s.parties).where(ne(s.parties.status, 'ended')),
      ctx.db.select({ c: count() }).from(s.parties).where(gte(s.parties.createdAt, since)),
    ]);
    return {
      users: users[0]?.c ?? 0,
      activeUsers24h: active[0]?.c ?? 0,
      pendingUsers: pending[0]?.c ?? 0,
      onlineNow: ctx.hub.online().length,
      activeParties: parties[0]?.c ?? 0,
      parties24h: partiesToday[0]?.c ?? 0,
      bot: ctx.discord.status(),
      activity: { configured: ctx.cfg.discordOAuth, clientId: ctx.cfg.DISCORD_CLIENT_ID ?? null },
      providers: ctx.providers.status().map((p) => ({ id: p.id, name: p.name, state: p.state, kind: p.kind, demo: p.demo })),
      metrics: ctx.monitor.last,
      mode: ctx.cfg.NEXUS_MODE,
      startedAt: ctx.startedAt,
    };
  });

  // ---------- users & access ----------
  app.get('/api/admin/users', async (req) => {
    requirePerm(req, 'users.manage');
    const { q, status } = parse(z.object({ q: z.string().max(60).optional(), status: z.enum(['active', 'pending', 'disabled']).optional() }), req.query);
    const where = [q ? ilike(s.users.displayName, `%${q.replace(/[%_]/g, '')}%`) : undefined, status ? eq(s.users.status, status) : undefined].filter(Boolean);
    const rows = await ctx.db.select().from(s.users).where(where.length ? and(...(where as never[])) : undefined).orderBy(desc(s.users.createdAt)).limit(200);
    // No watch history, no preferences: admins manage access, not people's viewing.
    return rows.map((u) => ({ id: u.id, discordId: u.discordId, username: u.username, displayName: u.displayName, avatarUrl: avatarUrl(u), role: u.role, status: u.status, isDemo: u.isDemo, createdAt: u.createdAt, lastSeenAt: u.lastSeenAt }));
  });

  app.patch('/api/admin/users/:id', async (req) => {
    const actor = requirePerm(req, 'users.manage');
    const { id } = req.params as { id: string };
    const body = parse(z.object({ status: z.enum(['active', 'pending', 'disabled']).optional(), role: z.enum(ROLES).optional() }), req.body);
    const target = await ctx.users.byId(id);
    if (!target) throw notFound('user');
    if (target.id === actor.id && (body.role || body.status === 'disabled')) throw forbidden('you cannot change your own role/status');
    if (body.role && !canAssignRole(actor.role, target.role, body.role)) throw forbidden('not allowed to assign this role');
    if (body.status && !canAssignRole(actor.role, target.role, target.role)) throw forbidden('not allowed to manage this user');
    if (ctx.cfg.owners.includes(target.discordId) && (body.role && body.role !== 'owner')) throw forbidden('configured owners are managed via OWNER_DISCORD_IDS');
    await ctx.db.update(s.users).set(body).where(eq(s.users.id, id));
    if (body.status === 'disabled') await ctx.users.revokeAllSessions(id);
    if (body.status === 'active' && target.status === 'pending') {
      await ctx.notifications.emit({ type: 'system.security', dedupeKey: `account:approved:${id}`, occurredAt: new Date().toISOString(), title: { ar: '✅ تم تفعيل حسابك في NEXUS+', en: '✅ Your NEXUS+ account is approved' }, body: { ar: 'أهلًا بك! افتح المنصة لإكمال الإعداد.', en: 'Welcome! Open NEXUS+ to finish setup.' }, audience: [id], link: '/welcome' });
    }
    await ctx.audit.log('admin', 'user.updated', { actorId: actor.id, target: id, meta: body, ip: req.ip });
    return { ok: true };
  });

  app.get('/api/admin/allowlist', async (req) => {
    requirePerm(req, 'users.manage');
    return ctx.db.select().from(s.allowlist).orderBy(desc(s.allowlist.createdAt));
  });
  app.post('/api/admin/allowlist', async (req) => {
    const actor = requirePerm(req, 'users.manage');
    const b = parse(z.object({ discordId: z.string().regex(/^\d{15,22}$/), note: z.string().max(100).optional() }), req.body);
    await ctx.db.insert(s.allowlist).values({ discordId: b.discordId, note: b.note ?? null, addedBy: actor.id }).onConflictDoNothing();
    const existing = await ctx.users.byDiscordId(b.discordId);
    if (existing?.status === 'pending') await ctx.db.update(s.users).set({ status: 'active' }).where(eq(s.users.id, existing.id));
    await ctx.audit.log('admin', 'allowlist.added', { actorId: actor.id, target: b.discordId });
    return { ok: true };
  });
  app.delete('/api/admin/allowlist/:discordId', async (req) => {
    const actor = requirePerm(req, 'users.manage');
    const { discordId } = req.params as { discordId: string };
    await ctx.db.delete(s.allowlist).where(eq(s.allowlist.discordId, discordId));
    await ctx.audit.log('admin', 'allowlist.removed', { actorId: actor.id, target: discordId });
    return { ok: true };
  });

  app.get('/api/admin/invites', async (req) => {
    requirePerm(req, 'users.manage');
    return ctx.db.select().from(s.platformInvites).orderBy(desc(s.platformInvites.createdAt)).limit(100);
  });
  app.post('/api/admin/invites', async (req) => {
    const actor = requirePerm(req, 'users.manage');
    const b = parse(z.object({ maxUses: z.number().int().min(1).max(50).default(1), expiresInHours: z.number().int().min(1).max(24 * 30).default(72) }), req.body);
    const code = shortCode(10);
    await ctx.db.insert(s.platformInvites).values({ code, createdBy: actor.id, maxUses: b.maxUses, expiresAt: new Date(Date.now() + b.expiresInHours * 3600_000) });
    await ctx.audit.log('admin', 'invite.created', { actorId: actor.id, meta: b });
    return { code, url: new URL(`/login?invite=${code}`, ctx.cfg.PUBLIC_URL).toString() };
  });
  app.delete('/api/admin/invites/:code', async (req) => {
    const actor = requirePerm(req, 'users.manage');
    await ctx.db.delete(s.platformInvites).where(eq(s.platformInvites.code, (req.params as { code: string }).code));
    await ctx.audit.log('admin', 'invite.revoked', { actorId: actor.id });
    return { ok: true };
  });

  // ---------- providers ----------
  app.get('/api/admin/providers', async (req) => {
    requirePerm(req, 'providers.manage');
    return { providers: ctx.providers.status(), cache: { entries: (await ctx.db.select({ c: count() }).from(s.cacheEntries))[0]?.c ?? 0 } };
  });
  app.patch('/api/admin/providers/:id', async (req) => {
    const actor = requirePerm(req, 'providers.manage');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ enabled: z.boolean().optional(), priority: z.number().int().min(0).max(1000).optional() }), req.body);
    if (b.enabled !== undefined && !(await ctx.providers.setEnabled(id, b.enabled))) throw notFound('provider');
    if (b.priority !== undefined) await ctx.providers.setPriority(id, b.priority);
    ctx.cache.clearMemory();
    await ctx.audit.log('admin', 'provider.updated', { actorId: actor.id, target: id, meta: b });
    return { ok: true };
  });
  app.post('/api/admin/providers/:id/test', async (req) => {
    requirePerm(req, 'providers.manage');
    return ctx.providers.test((req.params as { id: string }).id);
  });
  app.post('/api/admin/cache/purge', async (req) => {
    const actor = requirePerm(req, 'providers.manage');
    ctx.cache.clearMemory();
    await ctx.db.delete(s.cacheEntries);
    await ctx.audit.log('admin', 'cache.purged', { actorId: actor.id });
    return { ok: true };
  });

  // ---------- media library ----------
  app.get('/api/admin/media', async (req) => {
    requirePerm(req, 'providers.manage');
    return ctx.db.select().from(s.mediaItems).orderBy(desc(s.mediaItems.createdAt));
  });
  app.post('/api/admin/media', async (req) => {
    const actor = requirePerm(req, 'providers.manage');
    const b = parse(
      z.object({
        titleId: z.string().min(1).max(120),
        season: z.number().int().min(0).default(0),
        episode: z.number().int().min(0).default(0),
        path: z.string().min(1).max(400).regex(/^[^\0]+$/),
        license: z.string().min(3).max(200),
        container: z.string().max(10).optional(),
        videoCodec: z.string().max(40).optional(),
        audioCodec: z.string().max(40).optional(),
        subtitles: z.array(z.object({ lang: z.string().max(10), label: z.string().max(40), file: z.string().max(400), format: z.enum(['vtt', 'srt']) })).max(20).default([]),
      }),
      req.body,
    );
    const { resolveMediaPath } = await import('./system.js');
    if (!resolveMediaPath(ctx, b.path)) throw badRequest('file not found inside MEDIA_DIR');
    const [row] = await ctx.db.insert(s.mediaItems).values({ ...b, addedBy: actor.id }).returning();
    await ctx.audit.log('admin', 'media.added', { actorId: actor.id, target: row!.id, meta: { license: b.license } });
    const lib = ctx.providers.get('personal-library') as unknown as { refreshIndex?: () => Promise<void> } | undefined;
    await lib?.refreshIndex?.();
    return row;
  });
  app.delete('/api/admin/media/:id', async (req) => {
    const actor = requirePerm(req, 'providers.manage');
    await ctx.db.delete(s.mediaItems).where(eq(s.mediaItems.id, (req.params as { id: string }).id));
    await ctx.audit.log('admin', 'media.removed', { actorId: actor.id });
    return { ok: true };
  });

  // ---------- notifications & announcements ----------
  app.get('/api/admin/notifications', async (req) => {
    requirePerm(req, 'announcements.send');
    return { stats: await ctx.notifications.stats(), announcements: await ctx.guild.listAnnouncements(), guilds: ctx.discord.guilds(), configs: await ctx.guild.allConfigs() };
  });
  app.post('/api/admin/announcements/preview', async (req) => {
    requirePerm(req, 'announcements.send');
    return ctx.guild.preview(parse(announcementSchema, req.body));
  });
  app.post('/api/admin/announcements', async (req) => {
    const actor = requirePerm(req, 'announcements.send');
    return ctx.guild.announce(req.body, { id: actor.id, canEveryone: can(actor.role, 'announcements.everyone') });
  });
  app.delete('/api/admin/announcements/:id', async (req) => {
    const actor = requirePerm(req, 'announcements.send');
    await ctx.guild.cancel((req.params as { id: string }).id, actor.id);
    return { ok: true };
  });
  /** Platform-wide in-app/DM announcement through the personal notification engine (respects preferences). */
  app.post('/api/admin/broadcast', async (req) => {
    const actor = requirePerm(req, 'announcements.send');
    const b = parse(z.object({ type: z.enum(['system.announcement', 'system.maintenance', 'system.feature', 'system.update']), titleAr: z.string().min(1).max(200), titleEn: z.string().min(1).max(200), bodyAr: z.string().max(1000).default(''), bodyEn: z.string().max(1000).default(''), link: z.string().max(200).optional() }), req.body);
    const res = await ctx.notifications.emit({ type: b.type, dedupeKey: `broadcast:${actor.id}:${Date.now()}`, occurredAt: new Date().toISOString(), title: { ar: b.titleAr, en: b.titleEn }, body: { ar: b.bodyAr, en: b.bodyEn }, link: b.link });
    await ctx.audit.log('admin', 'broadcast.sent', { actorId: actor.id, meta: { type: b.type, recipients: res.created } });
    return res;
  });

  // ---------- Discord guild integration ----------
  app.get('/api/admin/guilds/:guildId', async (req) => {
    requirePerm(req, 'guild.configure');
    const { guildId } = req.params as { guildId: string };
    const config = await ctx.guild.config(guildId);
    const [checks, channels, roles] = await Promise.all([ctx.discord.diagnose(guildId, { channels: config.channels }), ctx.discord.listChannels(guildId), ctx.discord.listRoles(guildId)]);
    return { config, checks, channels, roles };
  });
  app.patch('/api/admin/guilds/:guildId', async (req) => {
    const actor = requirePerm(req, 'guild.configure');
    return ctx.guild.updateConfig((req.params as { guildId: string }).guildId, req.body, actor.id);
  });
  app.post('/api/admin/guilds/:guildId/roles', async (req) => {
    const actor = requirePerm(req, 'guild.configure');
    const { kind, confirm } = parse(z.object({ kind: z.enum(['movies', 'sports', 'parties']), confirm: z.literal(true) }), req.body);
    void confirm;
    return { roleId: await ctx.guild.createSubscriptionRole((req.params as { guildId: string }).guildId, kind, actor.id) };
  });

  // ---------- infrastructure ----------
  app.get('/api/admin/infrastructure', async (req) => {
    requirePerm(req, 'infra.view');
    const dbSize = await ctx.db.execute(sql`select pg_database_size(current_database())::bigint as size, (select count(*) from pg_stat_activity where datname = current_database())::int as connections`);
    const row = (dbSize as unknown as { rows: Array<{ size: string; connections: number }> }).rows[0];
    const usage = ctx.providers.status().map((p) => ({ id: p.id, requests: p.requests, rateLimit: p.rateLimit }));
    const parties = ctx.hub.connectionCount();
    // Rough bandwidth estimate: the server never relays third-party video; only library media streams count.
    return {
      metrics: await ctx.monitor.sample(),
      history: ctx.monitor.history,
      db: { sizeMb: row ? Math.round(Number(row.size) / 1e6) : null, connections: row?.connections ?? null, pool: { total: ctx.database.pool.totalCount, idle: ctx.database.pool.idleCount, waiting: ctx.database.pool.waitingCount } },
      websockets: parties,
      scheduler: ctx.scheduler.status(),
      apiUsage: usage,
      mode: ctx.cfg.NEXUS_MODE,
      bandwidthNote: 'Video from external providers is streamed directly to viewers; only Personal Library files consume server bandwidth.',
    };
  });
  app.post('/api/admin/tasks/:name/run', async (req) => {
    const actor = requirePerm(req, 'infra.view');
    const { name } = req.params as { name: string };
    await ctx.scheduler.runNow(name, true);
    await ctx.audit.log('admin', 'task.run', { actorId: actor.id, target: name });
    return ctx.scheduler.status().find((t) => t.name === name) ?? null;
  });

  // ---------- security ----------
  app.get('/api/admin/security', async (req) => {
    requirePerm(req, 'security.view');
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [logs, logins, failed, sessions] = await Promise.all([
      ctx.audit.list({ limit: 200 }),
      ctx.db.select({ c: count() }).from(s.auditLog).where(and(eq(s.auditLog.action, 'login'), gte(s.auditLog.createdAt, since))),
      ctx.db.select({ c: count() }).from(s.auditLog).where(and(eq(s.auditLog.category, 'security'), gte(s.auditLog.createdAt, since))),
      ctx.db.select({ c: count() }).from(s.sessions).where(and(isNull(s.sessions.revokedAt), gte(s.sessions.expiresAt, new Date()))),
    ]);
    const secrets = {
      APP_SECRET: !ctx.cfg.secretIsEphemeral,
      DISCORD_CLIENT_ID: !!ctx.cfg.DISCORD_CLIENT_ID,
      DISCORD_CLIENT_SECRET: !!ctx.cfg.DISCORD_CLIENT_SECRET,
      DISCORD_BOT_TOKEN: !!ctx.cfg.DISCORD_BOT_TOKEN,
      TMDB_READ_TOKEN: !!ctx.cfg.TMDB_READ_TOKEN,
      FOOTBALL_DATA_TOKEN: !!ctx.cfg.FOOTBALL_DATA_TOKEN,
      API_FOOTBALL_KEY: !!ctx.cfg.API_FOOTBALL_KEY,
      VAPID_KEYS: !!(ctx.cfg.VAPID_PUBLIC_KEY && ctx.cfg.VAPID_PRIVATE_KEY),
    };
    // Suspicious: many security events from the same (hashed) IP in 24h.
    const suspicious = await ctx.db
      .select({ ipHash: s.auditLog.ipHash, c: count() })
      .from(s.auditLog)
      .where(and(eq(s.auditLog.category, 'security'), gte(s.auditLog.createdAt, new Date(Date.now() - 86_400_000))))
      .groupBy(s.auditLog.ipHash)
      .having(sql`count(*) >= 5`);
    return { logs, logins7d: logins[0]?.c ?? 0, securityEvents7d: failed[0]?.c ?? 0, activeSessions: sessions[0]?.c ?? 0, secrets, suspicious, rateLimit: { global: '300 req/min per IP', auth: '20 req/min' } };
  });

  // ---------- backups ----------
  app.get('/api/admin/backups', async (req) => {
    requirePerm(req, 'backups.manage');
    return { backups: await ctx.backups.list(), available: await ctx.backups.available(), diskBytes: await ctx.backups.diskUsage(), retentionDays: ctx.cfg.BACKUP_RETENTION_DAYS, scheduleHour: ctx.cfg.BACKUP_CRON_HOUR };
  });
  app.post('/api/admin/backups', { config: { rateLimit: { max: 3, timeWindow: '5 minutes' } } }, async (req) => {
    const actor = requirePerm(req, 'backups.manage');
    const b = await ctx.backups.create('manual');
    await ctx.audit.log('admin', 'backup.created', { actorId: actor.id, target: b.id });
    return b;
  });
  app.post('/api/admin/backups/:id/verify', async (req) => {
    requirePerm(req, 'backups.manage');
    return ctx.backups.verify((req.params as { id: string }).id);
  });
  app.post('/api/admin/backups/:id/simulate', { config: { rateLimit: { max: 2, timeWindow: '5 minutes' } } }, async (req) => {
    const actor = requirePerm(req, 'backups.manage');
    const res = await ctx.backups.simulateRestore((req.params as { id: string }).id);
    await ctx.audit.log('admin', 'backup.restore_simulated', { actorId: actor.id, meta: res });
    return res;
  });
  app.get('/api/admin/backups/:id/download', async (req, reply) => {
    const actor = requirePerm(req, 'backups.manage');
    if (actor.role !== 'owner') throw forbidden('owner only');
    const b = await ctx.db.query.backups.findFirst({ where: eq(s.backups.id, (req.params as { id: string }).id) });
    if (!b) throw notFound('backup');
    const file = ctx.backups.filePath(b.file);
    if (!existsSync(file)) throw notFound('file');
    await ctx.audit.log('security', 'backup.downloaded', { actorId: actor.id, target: b.id, ip: req.ip });
    reply.header('content-disposition', `attachment; filename="${b.file}"`).type('application/octet-stream');
    return reply.send(createReadStream(file));
  });
  app.get('/api/admin/settings/export', async (req) => {
    const actor = requirePerm(req, 'backups.manage');
    await ctx.audit.log('admin', 'settings.exported', { actorId: actor.id });
    return {
      exportedAt: new Date().toISOString(),
      providers: await ctx.db.select({ id: s.providerSettings.id, enabled: s.providerSettings.enabled, priority: s.providerSettings.priority }).from(s.providerSettings),
      guilds: await ctx.guild.allConfigs(),
      allowlist: await ctx.db.select({ discordId: s.allowlist.discordId, note: s.allowlist.note }).from(s.allowlist),
    };
  });
}
