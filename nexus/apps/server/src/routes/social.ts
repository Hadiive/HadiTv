import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CHANNELS, EVENT_TYPES, type ClientMessage } from '@nexus/shared';
import type { Ctx } from '../context.js';
import { parse, requirePerm, requireUser } from '../auth/guard.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import type { Socket } from '../realtime/hub.js';

export function notificationRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/notifications/catalog', async () => EVENT_TYPES);

  app.get('/api/notifications', async (req) => {
    const u = requireUser(req);
    const q = parse(z.object({ unread: z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1').optional(), before: z.string().datetime().optional() }), req.query);
    return ctx.notifications.inbox(u.id, { unreadOnly: q.unread, before: q.before ? new Date(q.before) : undefined });
  });

  app.get('/api/notifications/history', async (req) => ctx.notifications.history(requireUser(req).id));

  app.delete('/api/notifications/history', async (req) => {
    const u = requireUser(req);
    await ctx.notifications.deleteHistory(u.id);
    return { ok: true };
  });

  app.post('/api/notifications/read', async (req) => {
    const u = requireUser(req);
    const b = parse(z.object({ ids: z.union([z.array(z.string().uuid()).max(200), z.literal('all')]) }), req.body);
    await ctx.notifications.markRead(u.id, b.ids);
    return { ok: true };
  });

  app.post('/api/notifications/:id/snooze', async (req) => {
    const u = requireUser(req);
    const { minutes } = parse(z.object({ minutes: z.number().int().min(5).max(1440) }), req.body);
    return { until: await ctx.notifications.snooze(u.id, (req.params as { id: string }).id, minutes) };
  });

  app.get('/api/notifications/settings', async (req) => {
    const u = requireUser(req);
    const [settings, channels] = await Promise.all([ctx.notifications.getSettings(u.id), ctx.notifications.channelStatuses(u.id)]);
    return { settings, channels, vapidPublicKey: ctx.webpush.publicKey };
  });

  app.patch('/api/notifications/settings', async (req) => ctx.notifications.updateSettings(requireUser(req).id, req.body as never));

  app.post('/api/notifications/channels/:channel/reset', async (req) => {
    const u = requireUser(req);
    const { channel } = req.params as { channel: string };
    if (!(CHANNELS as readonly string[]).includes(channel)) throw badRequest('unknown channel');
    await ctx.notifications.resetChannel(u.id, channel);
    return { ok: true };
  });

  app.get('/api/notifications/rules', async (req) => ctx.notifications.listRules(requireUser(req).id));
  app.post('/api/notifications/rules', async (req) => ctx.notifications.upsertRule(requireUser(req).id, req.body));
  app.put('/api/notifications/rules/:id', async (req) => ctx.notifications.upsertRule(requireUser(req).id, req.body, (req.params as { id: string }).id));
  app.delete('/api/notifications/rules/:id', async (req) => {
    await ctx.notifications.deleteRule(requireUser(req).id, (req.params as { id: string }).id);
    return { ok: true };
  });

  app.post('/api/notifications/test', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    const { channels } = parse(z.object({ channels: z.array(z.enum(CHANNELS)).min(1).max(3) }), req.body);
    return ctx.notifications.test(u.id, channels);
  });

  app.post('/api/push/subscribe', async (req) => {
    const u = requireUser(req);
    const sub = parse(z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }), req.body);
    await ctx.webpush.subscribe(u.id, sub, req.headers['user-agent']);
    await ctx.notifications.resetChannel(u.id, 'web_push');
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    const u = requireUser(req);
    const { endpoint } = parse(z.object({ endpoint: z.string().url().max(1000) }), req.body);
    await ctx.webpush.unsubscribe(u.id, endpoint);
    return { ok: true };
  });
}

export function partyRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/parties', async (req) => ctx.parties.listFor(requireUser(req).id));

  app.post('/api/parties', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const u = requirePerm(req, 'party.create');
    if (ctx.monitor.level === 'critical') throw new AppError(503, 'busy', 'The server is under heavy load — new parties are paused for a moment.');
    const body = req.body as { titleId?: string | null; matchId?: string | null; guildId?: string | null };
    let snapshot: { title?: string; poster?: string | null; matchLabel?: string } | null = null;
    if (body.titleId) {
      const prefs = await ctx.users.getPreferences(u.id);
      const d = await ctx.catalog.detail(body.titleId, prefs.locale).catch(() => null);
      if (d) snapshot = { title: d.title, poster: d.images.poster };
    }
    if (body.matchId) {
      const { match } = await ctx.football.match(body.matchId);
      if (match) snapshot = { ...snapshot, matchLabel: `${match.home.name} × ${match.away.name}` };
    }
    const party = await ctx.parties.create(u.id, req.body, snapshot);
    await ctx.audit.log('system', 'party.created', { actorId: u.id, target: party.id });
    return { id: party.id, code: party.code };
  });

  app.get('/api/parties/code/:code', async (req) => {
    const u = requireUser(req);
    const p = await ctx.parties.byCode((req.params as { code: string }).code);
    if (!p || p.status === 'ended') throw notFound('party');
    const check = await ctx.parties.canJoin(p, u.id);
    return { id: p.id, canJoin: check.ok, reason: check.reason };
  });

  app.get('/api/parties/:id', async (req) => {
    const u = requireUser(req);
    const p = await ctx.parties.get((req.params as { id: string }).id);
    const check = await ctx.parties.canJoin(p, u.id);
    if (!check.ok && p.hostId !== u.id) throw forbidden(check.reason);
    return ctx.parties.view(p);
  });

  app.post('/api/parties/:id/invite', async (req) => {
    const u = requireUser(req);
    const { userIds } = parse(z.object({ userIds: z.array(z.string().uuid()).min(1).max(50) }), req.body);
    return { invited: await ctx.parties.invite((req.params as { id: string }).id, u.id, userIds) };
  });

  app.post('/api/parties/:id/end', async (req) => {
    const u = requireUser(req);
    await ctx.parties.end((req.params as { id: string }).id, u.id);
    return { ok: true };
  });

  /** Group picks from aggregate taste — never reveals anyone's history. */
  app.get('/api/parties/:id/recommendations', async (req) => {
    const u = requireUser(req);
    const p = await ctx.parties.get((req.params as { id: string }).id);
    const view = await ctx.parties.view(p);
    if (!view.members.some((m) => m.userId === u.id)) throw forbidden('members only');
    const prefs = await ctx.users.getPreferences(u.id);
    const ids = view.members.filter((m) => m.connected || m.userId === u.id).map((m) => m.userId);
    return ctx.recs.forGroup(ids, prefs.locale, 10);
  });
}

/** WebSocket endpoint: auth → notifications + party sync. */
export function realtimeRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/ws', { websocket: true }, (socket, req) => {
    const sock = socket as unknown as Socket & { on: (e: string, cb: (...a: unknown[]) => void) => void; ping: () => void };
    let userId: string | null = req.user?.status === 'active' ? req.user.id : null;
    let displayName = req.user?.displayName ?? '';
    const joined = new Set<string>();
    let msgCount = 0;
    let windowStart = Date.now();

    const hello = () => {
      if (!userId) return;
      ctx.hub.add(userId, sock);
      ctx.hub.send(sock, { t: 'hello', userId, serverTime: Date.now() });
    };
    if (userId) hello();
    const authTimer = setTimeout(() => {
      if (!userId) sock.close(4001, 'auth timeout');
    }, 10_000);

    const heartbeat = setInterval(() => {
      try {
        sock.ping();
      } catch {
        /* closed */
      }
    }, 25_000);

    sock.on('message', (raw: unknown) => {
      void (async () => {
        if (Date.now() - windowStart > 10_000) {
          windowStart = Date.now();
          msgCount = 0;
        }
        if (++msgCount > 100) {
          sock.close(4008, 'rate limit');
          return;
        }
        let msg: ClientMessage;
        try {
          const text = String(raw);
          if (text.length > 8192) throw new Error('too large');
          msg = JSON.parse(text) as ClientMessage;
        } catch {
          ctx.hub.send(sock, { t: 'error', code: 'bad_message' });
          return;
        }
        try {
          if (msg.t === 'auth') {
            if (userId) return;
            const res = await ctx.users.resolveSession(String(msg.token ?? ''));
            if (!res || res.user.status !== 'active') {
              sock.close(4003, 'unauthorized');
              return;
            }
            userId = res.user.id;
            displayName = res.user.displayName;
            hello();
            return;
          }
          if (msg.t === 'ping') {
            ctx.hub.send(sock, { t: 'pong', id: msg.id, c: msg.c, s: Date.now() });
            return;
          }
          if (!userId) {
            ctx.hub.send(sock, { t: 'error', code: 'unauthorized' });
            return;
          }
          const uid = userId;
          const pid = 'partyId' in msg ? String(msg.partyId) : '';
          switch (msg.t) {
            case 'party.join':
              await ctx.parties.join(pid, uid, sock);
              joined.add(pid);
              break;
            case 'party.leave':
              await ctx.parties.leave(pid, uid, sock);
              joined.delete(pid);
              break;
            case 'party.control':
              await ctx.parties.control(pid, uid, { kind: msg.kind, position: msg.position, rate: msg.rate });
              break;
            case 'party.ready':
              await ctx.parties.setReady(pid, uid, !!msg.ready);
              break;
            case 'party.readycheck':
              await ctx.parties.readyCheck(pid, uid);
              break;
            case 'party.countdown':
              await ctx.parties.countdown(pid, uid, Number(msg.seconds) || 5);
              break;
            case 'party.reaction':
              await ctx.parties.reaction(pid, uid, String(msg.emoji));
              break;
            case 'party.chat':
              await ctx.parties.chat(pid, uid, String(msg.text ?? ''), displayName);
              break;
            case 'party.vote.start':
              await ctx.parties.startVote(pid, uid, msg.kind, msg.payload ?? {}, msg.options);
              break;
            case 'party.vote.cast':
              await ctx.parties.castVote(pid, uid, String(msg.voteId), String(msg.option));
              break;
            case 'party.transfer':
              await ctx.parties.transferHost(pid, uid, String(msg.userId));
              break;
            case 'party.role':
              await ctx.parties.setRole(pid, uid, String(msg.userId), msg.role === 'cohost' ? 'cohost' : 'member');
              break;
            case 'party.kick':
              await ctx.parties.kick(pid, uid, String(msg.userId));
              break;
            case 'party.content':
              await ctx.parties.setContent(pid, uid, String(msg.titleId), msg.season ?? null, msg.episode ?? null);
              break;
            case 'party.source':
              await ctx.parties.setSource(pid, uid, !!msg.hasSource);
              break;
            case 'party.end':
              await ctx.parties.end(pid, uid);
              break;
            default:
              ctx.hub.send(sock, { t: 'error', code: 'unknown_type' });
          }
        } catch (err) {
          const e = err as AppError;
          ctx.hub.send(sock, { t: 'error', code: e.code ?? 'error', message: e.message, ref: msg.t });
        }
      })();
    });

    sock.on('close', () => {
      clearTimeout(authTimer);
      clearInterval(heartbeat);
      if (!userId) return;
      const uid = userId;
      const left = ctx.hub.remove(uid, sock);
      for (const pid of new Set([...left, ...joined])) {
        if (!ctx.hub.isConnected(pid, uid)) void ctx.parties.leave(pid, uid).catch(() => undefined);
      }
    });
  });
}
