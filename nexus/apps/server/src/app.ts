import { DEFAULT_TIMEZONE, localParts } from '@nexus/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import compress from '@fastify/compress';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { lt, and, isNotNull } from 'drizzle-orm';
import type { Config } from './config.js';
import type { Ctx } from './context.js';
import { createDatabase, runMigrations, type Database } from './db/client.js';
import * as s from './db/schema.js';
import { Cache } from './lib/cache.js';
import { SecretBox } from './lib/crypto.js';
import { AppError } from './lib/errors.js';
import { ProviderRegistry } from './providers/registry.js';
import { DemoMetadataProvider, DemoStreamProvider } from './providers/metadata/demo.js';
import { TmdbProvider } from './providers/metadata/tmdb.js';
import { TvmazeProvider } from './providers/metadata/tvmaze.js';
import { PersonalLibraryProvider, RealDebridProvider, StremioAddonProvider } from './providers/streams/personal.js';
import { DemoFootballProvider } from './providers/football/demo.js';
import { ApiFootballProvider, FootballDataProvider } from './providers/football/real.js';
import { RealtimeHub } from './realtime/hub.js';
import { AuditService } from './services/audit.js';
import { UserService } from './services/users.js';
import { LibraryService } from './services/library.js';
import { CatalogService } from './services/catalog.js';
import { RecommendationService } from './services/recommendations.js';
import { FootballService } from './services/football.js';
import { NotificationService } from './services/notifications.js';
import { PartyService } from './services/parties.js';
import { LoadMonitor } from './services/monitor.js';
import { BackupService } from './services/backups.js';
import { WebPushService } from './services/webpush.js';
import { DiscordDmSender, GuildService } from './services/guild.js';
import { Scheduler } from './jobs/scheduler.js';
import { DiscordJsBridge, NullBridge, type DiscordBridge } from './bot/bridge.js';
import { registerHandlers } from './bot/handlers.js';
import { registerAuth } from './auth/guard.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { catalogRoutes } from './routes/catalog.js';
import { footballRoutes } from './routes/football.js';
import { notificationRoutes, partyRoutes, realtimeRoutes } from './routes/social.js';
import { adminRoutes } from './routes/admin.js';
import { systemRoutes } from './routes/system.js';

export interface BuildOptions {
  cfg: Config;
  /** Start Discord bot + scheduled tasks (off in tests). */
  background?: boolean;
  database?: Database;
  now?: () => number;
  bridge?: DiscordBridge;
}

export async function buildApp(opts: BuildOptions): Promise<{ app: FastifyInstance; ctx: Ctx }> {
  const { cfg } = opts;
  const app = Fastify({
    logger: cfg.NODE_ENV === 'test' ? false : { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] },
    trustProxy: cfg.TRUST_PROXY,
    bodyLimit: 1_000_000,
  });

  const database = opts.database ?? createDatabase(cfg.DATABASE_URL, cfg.DATABASE_POOL_MAX);
  await runMigrations(database);
  const db = database.db;
  const cache = new Cache(db);
  const box = new SecretBox(cfg.secret);
  const hub = new RealtimeHub();
  const audit = new AuditService(db, cfg.secret);

  // Discord bridge (bot). Without a token, everything else still works.
  const bridge: DiscordBridge = opts.bridge ?? (cfg.DISCORD_BOT_TOKEN && (cfg.DISCORD_ENABLE_BOT || cfg.isProd || cfg.NODE_ENV === 'development') && opts.background ? new DiscordJsBridge(cfg.DISCORD_BOT_TOKEN) : new NullBridge());

  const users = new UserService(db, cfg, audit, async (discordId) => (cfg.DISCORD_GUILD_ID ? bridge.isGuildMember(cfg.DISCORD_GUILD_ID, discordId) : null));
  const library = new LibraryService(db, users);

  // Notifications need the hub; provider transitions emit system events.
  const notifications = new NotificationService(db, users, hub, app.log);
  const providers = new ProviderRegistry(db, (p, state, error) => {
    app.log.warn({ provider: p.id, state, error }, 'provider state changed');
    const bucket = Math.floor(Date.now() / (30 * 60_000));
    void notifications
      .emit({
        type: state === 'down' ? 'system.provider_down' : 'system.provider_up',
        dedupeKey: `provider:${p.id}:${state}:${bucket}`,
        occurredAt: new Date().toISOString(),
        title: state === 'down' ? { ar: `⚠️ توقف مصدر: ${p.name}`, en: `⚠️ Provider down: ${p.name}` } : { ar: `✅ عاد المصدر للعمل: ${p.name}`, en: `✅ Provider recovered: ${p.name}` },
        body: state === 'down' ? { ar: 'نعرض آخر بيانات محفوظة، وسنستأنف التحديث تلقائيًا.', en: 'Showing last known data; updates resume automatically.' } : { ar: 'تم استئناف التحديث.', en: 'Updates resumed.' },
        link: '/status',
      })
      .catch(() => undefined);
  });

  // Providers — every one optional, pluggable and switchable from the admin panel.
  if (cfg.demoContent) providers.register(new DemoMetadataProvider(), 300);
  providers.register(new TmdbProvider(cfg.TMDB_READ_TOKEN, cfg.TMDB_REGION), 10);
  providers.register(new TvmazeProvider(), 50);
  if (cfg.demoContent) providers.register(new DemoStreamProvider(), 200);
  const library_ = new PersonalLibraryProvider(db, true);
  providers.register(library_, 20);
  providers.register(new StremioAddonProvider(db, box), 60);
  providers.register(new RealDebridProvider(db, box), 70);
  providers.register(new FootballDataProvider(cfg.FOOTBALL_DATA_TOKEN), 10);
  providers.register(new ApiFootballProvider(cfg.API_FOOTBALL_KEY), 20);
  if (cfg.demoContent) providers.register(new DemoFootballProvider(opts.now), 300);
  await providers.load();
  await library_.refreshIndex().catch(() => undefined);

  const catalog = new CatalogService(db, cfg, cache, providers);
  const recs = new RecommendationService(catalog, library, users);
  const football = new FootballService(db, cache, providers, opts.now);
  football.setEmitter(async (e) => void (await notifications.emit(e)));
  const parties = new PartyService(db, hub, opts.now);
  const monitor = new LoadMonitor(database.pool, path.resolve(cfg.BACKUP_DIR, '..'));
  const backups = new BackupService(db, cfg.DATABASE_URL, cfg.BACKUP_DIR, cfg.BACKUP_RETENTION_DAYS);
  const webpush = new WebPushService(db, cfg.VAPID_SUBJECT);
  await webpush.init(cfg.VAPID_PUBLIC_KEY, cfg.VAPID_PRIVATE_KEY).catch((err) => app.log.warn({ err }, 'web push disabled'));
  const guild = new GuildService(db, bridge, audit, cfg.PUBLIC_URL);
  const scheduler = new Scheduler(() => monitor.level !== 'normal', app.log);

  notifications.registerSender(new DiscordDmSender(bridge, cfg.PUBLIC_URL));
  notifications.registerSender(webpush);

  const ctx: Ctx = { cfg, now: opts.now ?? Date.now, database, db, cache, box, log: app.log, providers, hub, audit, users, library, catalog, recs, football, notifications, parties, monitor, backups, scheduler, webpush, discord: bridge, guild, startedAt: new Date() };

  parties.setHooks({
    emit: async (e) => void (await notifications.emit(e)),
    onCreated: async (p, o) => {
      if (p.guildId && o.createVoiceChannel) await guild.createPartyRoom(p.guildId, p.id, p.name).catch((err) => app.log.warn({ err }, 'temp room failed'));
      if (p.guildId && p.visibility === 'friends') {
        const kind = p.matchId ? 'sports' : p.type === 'movie_night' ? 'movies' : 'parties';
        const snap = (p.snapshot ?? {}) as { title?: string; matchLabel?: string };
        await guild
          .autoAnnounce(p.guildId, kind, `party:${p.id}:announce`, {
            title: p.matchId ? `⚽ الليلة الكروية بدأت! ${snap.matchLabel ?? ''}` : `🍿 ${p.status === 'scheduled' ? 'ليلة سينما مجدولة' : 'بدأت جلسة مشاهدة'}: ${snap.title ?? p.name}`,
            body: `${p.name}\nالكود: ${p.code}`,
            link: `/party/${p.id}`,
          })
          .catch(() => undefined);
      }
    },
    onEnded: async () => void (await guild.cleanupRooms().catch(() => undefined)),
  });

  monitor.onChange((level, prev, m) => {
    football.shedLoad = level !== 'normal';
    parties.maxActiveParties = level === 'critical' ? 0 : 50;
    app.log.warn({ level, prev }, 'load level changed');
    if (level === 'critical') {
      void (async () => {
        const admins = (await db.select({ id: s.users.id, role: s.users.role }).from(s.users)).filter((u) => u.role === 'owner' || u.role === 'admin').map((u) => u.id);
        await notifications.emit({ type: 'system.maintenance', dedupeKey: `pressure:${Math.floor(Date.now() / 3600_000)}`, occurredAt: m.at, title: { ar: '🔥 ضغط مرتفع على الخادم', en: '🔥 High server load' }, body: { ar: `CPU ${m.cpu.percent}% · RAM ${m.memory.systemUsedPercent}% · تأخير ${m.eventLoopLagMs}ms. تم إيقاف المهام الثانوية مؤقتًا.`, en: `CPU ${m.cpu.percent}% · RAM ${m.memory.systemUsedPercent}% · lag ${m.eventLoopLagMs}ms. Secondary tasks paused.` }, audience: admins, priority: 'high', link: '/admin/infrastructure' });
      })().catch(() => undefined);
    }
  });

  // ---------- HTTP plumbing ----------
  await app.register(cookie, { secret: cfg.secret.toString('base64') });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:', 'https:'],
        connectSrc: ["'self'", 'https:', 'wss:', 'ws:'],
        fontSrc: ["'self'", 'data:'],
        frameSrc: ['https://www.youtube-nocookie.com'],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'", 'https://discord.com'],
        // The Activity runs in an iframe on Discord's domains.
        frameAncestors: ["'self'", 'https://discord.com', 'https://ptb.discord.com', 'https://canary.discord.com', 'https://*.discordsays.com'],
        upgradeInsecureRequests: cfg.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    frameguard: false,
    hsts: cfg.isProd ? undefined : false,
  });
  await app.register(compress, { global: true, encodings: ['br', 'gzip'], threshold: 1024 });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.code, message: err.message, details: err.details });
    const e = err as { statusCode?: number; message: string; code?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.code ?? 'error', message: e.message });
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong' });
  });

  registerAuth(app, ctx);
  // After auth so limits are per signed-in user (friends behind one home NAT share an IP), else per IP.
  // Static assets are not limited.
  await app.register(rateLimit, {
    hook: 'preHandler',
    max: (req) => (req.user ? 600 : 120),
    timeWindow: '1 minute',
    keyGenerator: (req) => (req.user ? `u:${req.user.id}` : `ip:${req.ip}`),
    allowList: (req) => req.url === '/api/health' || !(req.url.startsWith('/api/') || req.url.startsWith('/ws')),
  });
  authRoutes(app, ctx);
  meRoutes(app, ctx);
  catalogRoutes(app, ctx);
  footballRoutes(app, ctx);
  notificationRoutes(app, ctx);
  partyRoutes(app, ctx);
  adminRoutes(app, ctx);
  systemRoutes(app, ctx);
  realtimeRoutes(app, ctx);

  // ---------- SPA ----------
  const webDist = path.resolve(cfg.WEB_DIST);
  if (existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders: (res, file) => {
        // @fastify/static 11 passes the Fastify reply here (not the raw ServerResponse).
        const r = res as unknown as { header(k: string, v: string): unknown };
        r.header('cache-control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) return reply.code(404).send({ error: 'not_found' });
      return reply.type('text/html').header('cache-control', 'no-cache').sendFile('index.html');
    });
  }

  // ---------- background work ----------
  if (opts.background) {
    scheduler.add({ name: 'notifications.due', everyMs: 30_000, priority: 'core', run: () => notifications.processDue() });
    scheduler.add({ name: 'notifications.digests', everyMs: 60_000, priority: 'core', run: () => notifications.processDigests() });
    scheduler.add({ name: 'parties.scheduled', everyMs: 60_000, priority: 'core', run: () => parties.activateScheduled() });
    scheduler.add({ name: 'parties.sweep', everyMs: 30 * 60_000, priority: 'secondary', run: () => parties.sweepAbandoned() });
    scheduler.add({ name: 'announcements.scheduled', everyMs: 60_000, priority: 'core', run: () => guild.processScheduled() });
    scheduler.add({ name: 'guild.cleanupRooms', everyMs: 5 * 60_000, priority: 'secondary', run: () => guild.cleanupRooms() });
    scheduler.add({ name: 'football.tick', everyMs: 60_000, priority: 'core', run: () => football.tick() });
    scheduler.add({ name: 'monitor.sample', everyMs: 10_000, priority: 'core', run: () => monitor.sample().then((m) => m.level) });
    scheduler.add({ name: 'cache.purge', everyMs: 6 * 3600_000, priority: 'secondary', run: () => cache.purgeExpired() });
    scheduler.add({ name: 'providers.health', everyMs: 15 * 60_000, priority: 'secondary', initialDelayMs: 20_000, run: async () => Promise.all(providers.status().filter((p) => p.configured && p.enabled && p.requiresKey).map((p) => providers.test(p.id))) });
    scheduler.add({
      name: 'sessions.cleanup',
      everyMs: 24 * 3600_000,
      priority: 'secondary',
      run: async () => (await db.delete(s.sessions).where(lt(s.sessions.expiresAt, new Date()))).rowCount,
    });
    scheduler.add({
      name: 'events.cleanup',
      everyMs: 24 * 3600_000,
      priority: 'secondary',
      // Keep event keys 30 days for idempotency, then prune.
      run: async () => {
        const ev = (await db.delete(s.events).where(and(isNotNull(s.events.processedAt), lt(s.events.createdAt, new Date(Date.now() - 30 * 86_400_000))))).rowCount;
        // Audit log retention: 180 days.
        const audit = (await db.delete(s.auditLog).where(lt(s.auditLog.createdAt, new Date(Date.now() - 180 * 86_400_000)))).rowCount;
        return `${ev} events, ${audit} audit rows`;
      },
    });
    scheduler.add({
      name: 'backups.daily',
      everyMs: 30 * 60_000,
      priority: 'core',
      run: async () => {
        // BACKUP_CRON_HOUR is in the platform's default time zone (Asia/Riyadh), not the server's local clock.
        if (localParts(new Date(), DEFAULT_TIMEZONE).hour !== cfg.BACKUP_CRON_HOUR) return 'not now';
        const latest = (await backups.list())[0];
        if (latest && Date.now() - latest.createdAt.getTime() < 20 * 3600_000) return 'already done';
        if (!(await backups.available())) return 'pg_dump unavailable';
        const b = await backups.create('scheduled');
        if (b.status === 'ok') await backups.verify(b.id);
        await backups.enforceRetention();
        return b.status;
      },
    });
    if (bridge instanceof DiscordJsBridge) {
      registerHandlers(bridge.client, ctx);
      bridge.start().catch((err) => app.log.error({ err }, 'Discord bot login failed — platform continues without the bot'));
    }
    scheduler.start();
  }

  app.addHook('onClose', async () => {
    scheduler.stop();
    monitor.stop();
    if (bridge instanceof DiscordJsBridge) await bridge.stop().catch(() => undefined);
    if (!opts.database) await database.close();
  });

  return { app, ctx };
}
