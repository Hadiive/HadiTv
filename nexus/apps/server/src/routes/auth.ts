import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { CSRF_COOKIE, SESSION_COOKIE, parse, requireUser } from '../auth/guard.js';
import { randomToken, safeEqual } from '../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { fetchJson, HttpError } from '../lib/http.js';
import type { DiscordProfile } from '../services/users.js';

const DISCORD_API = 'https://discord.com/api/v10';

export const DEMO_PERSONAS = {
  owner: { id: 'demo-owner', username: 'hadi', global_name: 'Hadi (Demo Owner)', role: 'owner' as const },
  sara: { id: 'demo-sara', username: 'sara', global_name: 'Sara (Demo)', role: 'member' as const },
  omar: { id: 'demo-omar', username: 'omar', global_name: 'Omar (Demo)', role: 'member' as const },
  lina: { id: 'demo-lina', username: 'lina', global_name: 'Lina (Demo)', role: 'moderator' as const },
};

async function exchangeCode(ctx: Ctx, code: string, redirectUri?: string) {
  const body = new URLSearchParams({
    client_id: ctx.cfg.DISCORD_CLIENT_ID!,
    client_secret: ctx.cfg.DISCORD_CLIENT_SECRET!,
    grant_type: 'authorization_code',
    code,
  });
  if (redirectUri) body.set('redirect_uri', redirectUri);
  const token = await fetchJson<{ access_token: string; token_type: string; scope: string }>(`${DISCORD_API}/oauth2/token`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const me = await fetchJson<DiscordProfile>(`${DISCORD_API}/users/@me`, { headers: { authorization: `Bearer ${token.access_token}` } });
  return { token, me };
}

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const cookieOpts = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: ctx.cfg.isProd, maxAge: 30 * 86400 };
  const redirectUri = new URL('/api/auth/discord/callback', ctx.cfg.PUBLIC_URL).toString();

  app.get('/api/auth/config', async () => ({
    discordOAuth: ctx.cfg.discordOAuth,
    clientId: ctx.cfg.DISCORD_CLIENT_ID ?? null,
    devLogin: ctx.cfg.devLogin,
    personas: ctx.cfg.devLogin ? Object.entries(DEMO_PERSONAS).map(([key, p]) => ({ key, name: p.global_name, role: p.role })) : [],
  }));

  app.get('/api/auth/discord', async (req, reply) => {
    if (!ctx.cfg.discordOAuth) throw badRequest('Discord OAuth is not configured');
    const q = req.query as { invite?: string };
    const state = randomToken(18);
    reply.setCookie('nx_oauth', JSON.stringify({ state, invite: q.invite?.slice(0, 40) ?? null }), { ...cookieOpts, maxAge: 600 });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({ client_id: ctx.cfg.DISCORD_CLIENT_ID!, response_type: 'code', redirect_uri: redirectUri, scope: 'identify', state, prompt: 'none' }).toString();
    return reply.redirect(url.toString());
  });

  app.get('/api/auth/discord/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const raw = req.cookies.nx_oauth;
    reply.clearCookie('nx_oauth', { path: '/' });
    if (q.error) return reply.redirect('/login?error=denied');
    let saved: { state: string; invite: string | null } | null = null;
    try {
      saved = raw ? JSON.parse(raw) : null;
    } catch {
      saved = null;
    }
    if (!q.code || !q.state || !saved || !safeEqual(q.state, saved.state)) {
      await ctx.audit.log('security', 'oauth.state_mismatch', { ip: req.ip });
      return reply.redirect('/login?error=state');
    }
    try {
      const { me } = await exchangeCode(ctx, q.code, redirectUri);
      const { user } = await ctx.users.upsertFromDiscord(me, { inviteCode: saved.invite, ip: req.ip });
      if (user.status === 'disabled') {
        await ctx.audit.log('security', 'login.blocked_disabled', { actorId: user.id, ip: req.ip });
        return reply.redirect('/login?error=disabled');
      }
      const token = await ctx.users.createSession(user.id, 'web', { userAgent: req.headers['user-agent'], ip: req.ip });
      reply.setCookie(SESSION_COOKIE, token, cookieOpts);
      await ctx.audit.log('auth', 'login', { actorId: user.id, meta: { source: 'web' }, ip: req.ip });
      return reply.redirect(user.status === 'pending' ? '/pending' : user.onboarded ? '/' : '/welcome');
    } catch (err) {
      await ctx.audit.log('security', 'login.failed', { meta: { reason: (err as Error).message.slice(0, 100) }, ip: req.ip });
      return reply.redirect('/login?error=exchange');
    }
  });

  /** Discord Activity: the Embedded App SDK authorize() code is exchanged here. */
  app.post('/api/auth/activity', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    if (!ctx.cfg.discordOAuth) throw badRequest('Discord OAuth is not configured');
    const body = parse(z.object({ code: z.string().min(5).max(200) }), req.body);
    try {
      const { token, me } = await exchangeCode(ctx, body.code);
      const { user } = await ctx.users.upsertFromDiscord(me, { ip: req.ip });
      if (user.status === 'disabled') throw forbidden('account_disabled');
      const session = await ctx.users.createSession(user.id, 'activity', { userAgent: req.headers['user-agent'], ip: req.ip });
      await ctx.audit.log('auth', 'login', { actorId: user.id, meta: { source: 'activity' }, ip: req.ip });
      // access_token is returned only so the SDK can call authenticate(); it is never stored.
      return { accessToken: token.access_token, sessionToken: session, user: ctx.users.toMe(user, await ctx.users.getPreferences(user.id)) };
    } catch (err) {
      if (err instanceof HttpError) {
        await ctx.audit.log('security', 'login.failed', { meta: { source: 'activity', status: err.status }, ip: req.ip });
        throw badRequest('Discord authorization failed');
      }
      throw err;
    }
  });

  /** Development-only demo personas (never available in production). */
  app.post('/api/auth/dev', async (req, reply) => {
    if (!ctx.cfg.devLogin) throw notFound('route');
    const { persona } = parse(z.object({ persona: z.enum(['owner', 'sara', 'omar', 'lina']) }), req.body);
    const p = DEMO_PERSONAS[persona];
    const { user } = await ctx.users.upsertFromDiscord({ id: p.id, username: p.username, global_name: p.global_name, avatar: null }, { isDemo: true });
    await ctx.db.update(s.users).set({ status: 'active', role: p.role, isDemo: true }).where(eq(s.users.id, user.id));
    const token = await ctx.users.createSession(user.id, 'dev', { userAgent: req.headers['user-agent'], ip: req.ip });
    reply.setCookie(SESSION_COOKIE, token, cookieOpts);
    const fresh = (await ctx.users.byId(user.id))!;
    return { sessionToken: token, user: ctx.users.toMe(fresh, await ctx.users.getPreferences(user.id)) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.sessionId) await ctx.users.revokeSession(req.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(CSRF_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    if (!req.user) return { user: null };
    const prefs = await ctx.users.getPreferences(req.user.id);
    return { user: ctx.users.toMe(req.user, prefs), preferences: prefs };
  });

  app.get('/api/auth/sessions', async (req) => {
    const u = requireUser(req);
    const rows = await ctx.users.listSessions(u.id);
    return rows.map((r) => ({ ...r, id: r.id.slice(0, 12), current: r.id === req.sessionId }));
  });

  app.delete('/api/auth/sessions/:prefix', async (req) => {
    const u = requireUser(req);
    const { prefix } = req.params as { prefix: string };
    const rows = await ctx.users.listSessions(u.id);
    const target = rows.find((r) => r.id.startsWith(prefix) && prefix.length >= 8);
    if (!target) throw notFound('session');
    await ctx.users.revokeSession(target.id);
    await ctx.audit.log('security', 'session.revoked', { actorId: u.id });
    return { ok: true };
  });

  app.post('/api/auth/sessions/revoke-others', async (req) => {
    const u = requireUser(req);
    await ctx.users.revokeAllSessions(u.id, req.sessionId ?? undefined);
    await ctx.audit.log('security', 'session.revoked_all', { actorId: u.id });
    return { ok: true };
  });
}
